//! Windows audio output devices, and which one Sonora plays on.
//!
//! Uses public Core Audio COM APIs (`IMMDeviceEnumerator`, `IPropertyStore`) to
//! inspect active playback endpoints and detect hardware form factors and
//! transport kinds (wired / wireless / Bluetooth). The YouTube Music page plays
//! on the chosen device itself (page_output.rs), without altering Windows'
//! system-wide default.
//!
//! Where WebView2 does not let the page do that, Windows' per-app setting
//! (`AudioPolicyConfig`) routes Sonora's process tree (`sonora.exe` and its
//! WebView2 child processes) instead. Windows stores that setting per program
//! file, so it also moves the sound of other apps built on WebView2.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, Runtime};

use crate::page_output;

const TREE_RESCAN_INTERVAL: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AudioDeviceType {
    Speaker,
    Headphones,
    Headset,
    Earbuds,
    Monitor,
    Dac,
    Handset,
    Generic,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AudioTransport {
    Wired,
    Wireless,
    Bluetooth,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AudioOutputDevice {
    pub id: String,
    pub name: String,
    pub description: String,
    pub device_type: AudioDeviceType,
    pub transport: AudioTransport,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AudioOutputSnapshot {
    pub devices: Vec<AudioOutputDevice>,
    pub selected_device_id: Option<String>,
    pub effective_device_id: Option<String>,
    pub can_route_per_app: bool,
}

/// What Windows' per-app setting does for Sonora.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
enum WindowsRoute {
    /// Not looked at yet. Versions up to 0.10.5 always used it, and it outlives them.
    #[default]
    Unknown,
    /// Nothing: the page picks the device.
    Unused,
    /// It picks the device, because the page cannot.
    InUse,
}

#[derive(Default)]
pub struct AudioOutputState {
    /// The chosen device. Kept while it is switched off, so Sonora plays on it
    /// again when it is back.
    selected_device_id: Mutex<Option<String>>,
    /// Its name, which is what the page knows it by.
    selected_name: Mutex<Option<String>>,
    windows_route: Mutex<WindowsRoute>,
    applied_pids: Mutex<HashMap<u32, Option<String>>>,
    last_tree_scan: Mutex<Option<Instant>>,
    /// Held while routing is applied, so a background re-check and a device
    /// change never interleave and steer a stream to the old device.
    routing: Mutex<()>,
}

impl AudioOutputState {
    pub fn has_choice(&self) -> bool {
        self.selected_device_id.lock().is_ok_and(|id| id.is_some())
    }

    /// Whether Sonora's processes have to be steered one by one.
    pub fn routes_through_windows(&self) -> bool {
        self.windows_route() == WindowsRoute::InUse
    }

    fn windows_route(&self) -> WindowsRoute {
        self.windows_route.lock().map(|r| *r).unwrap_or_default()
    }

    fn set_windows_route(&self, route: WindowsRoute) {
        if let Ok(mut current) = self.windows_route.lock() {
            *current = route;
        }
    }

    /// Cheap: true at most once every `TREE_RESCAN_INTERVAL`, and only while a
    /// device is chosen. The caller then runs `route_process_tree`, off the
    /// main thread (see `ytm_report`).
    pub fn claim_tree_scan(&self) -> bool {
        let Ok(selected) = self.selected_device_id.lock() else {
            return false;
        };
        if selected.is_none() {
            return false;
        }
        drop(selected);

        let now = Instant::now();
        let Ok(mut last_scan) = self.last_tree_scan.lock() else {
            return false;
        };
        if let Some(prev) = *last_scan
            && now.duration_since(prev) < TREE_RESCAN_INTERVAL
        {
            return false;
        }
        *last_scan = Some(now);
        true
    }

    /// Steers Sonora processes started since the last check (WebView2 can add
    /// some mid-session) to the chosen device. Snapshots the process list and
    /// talks to Windows' audio policy, so it is kept off the main thread.
    pub fn route_process_tree(&self) {
        let Ok(_routing) = self.routing.lock() else {
            return;
        };
        // Read the choice now, not when the check was claimed: the user may
        // have changed device since.
        let Some(target) = self.selected_device_id.lock().ok().and_then(|s| s.clone()) else {
            return;
        };

        let pids = sonora_process_tree_pids();
        let Ok(mut applied) = self.applied_pids.lock() else {
            return;
        };
        let live_pids: HashSet<u32> = pids.iter().copied().collect();
        applied.retain(|pid, _| live_pids.contains(pid));
        let pending: Vec<u32> = pids
            .into_iter()
            .filter(|pid| {
                applied
                    .get(pid)
                    .is_none_or(|prev| prev.as_deref() != Some(&target))
            })
            .collect();
        if pending.is_empty() {
            return;
        }
        if apply_endpoint_to_pids(&pending, Some(&target)).is_ok() {
            for pid in pending {
                applied.insert(pid, Some(target.clone()));
            }
        }
    }

    /// Has Sonora play on a device: the page itself, or Windows' per-app
    /// setting where the page cannot. Call it with `routing` held.
    fn route<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        device_id: Option<&str>,
        name: Option<&str>,
    ) -> Result<(), String> {
        match page_output::play_on(app, name) {
            Ok(_) => {
                // Left alone, Windows' setting would keep moving other apps' sound.
                if self.windows_route() != WindowsRoute::Unused {
                    let previous = self.selected_device_id.lock().ok().and_then(|s| s.clone());
                    for id in previous.as_deref().into_iter().chain(device_id) {
                        clear_windows_route(id);
                    }
                    self.set_windows_route(WindowsRoute::Unused);
                }
                Ok(())
            }
            Err(reason) => {
                log::warn!("using Windows' per-app audio setting: {reason}");
                let pids = sonora_process_tree_pids();
                apply_endpoint_to_pids(&pids, device_id)?;
                if let Ok(mut applied) = self.applied_pids.lock() {
                    applied.clear();
                    for pid in pids {
                        applied.insert(pid, device_id.map(str::to_string));
                    }
                }
                if let Ok(mut last_scan) = self.last_tree_scan.lock() {
                    *last_scan = Some(Instant::now());
                }
                self.set_windows_route(WindowsRoute::InUse);
                Ok(())
            }
        }
    }

    fn remember(&self, device_id: Option<String>, name: Option<String>) {
        if let Ok(mut selected) = self.selected_device_id.lock() {
            *selected = device_id;
        }
        if let Ok(mut selected) = self.selected_name.lock() {
            *selected = name;
        }
    }

    /// The choice shows as selected only while its device is connected. Windows
    /// can give a Bluetooth device a new id when it comes back, so the name
    /// counts as well, as it does on the page.
    fn snapshot(&self, devices: Vec<AudioOutputDevice>) -> AudioOutputSnapshot {
        let id = self.selected_device_id.lock().ok().and_then(|s| s.clone());
        let name = self.selected_name.lock().ok().and_then(|s| s.clone());
        let selected = devices
            .iter()
            .find(|device| id.as_ref() == Some(&device.id))
            .or_else(|| {
                devices
                    .iter()
                    .find(|device| id.is_some() && name.as_ref() == Some(&device.name))
            })
            .map(|device| device.id.clone());
        build_snapshot(devices, selected)
    }
}

/// Classifies transport and device type from Windows Core Audio endpoint metadata.
pub fn classify_audio_device(
    friendly_name: &str,
    device_desc: &str,
    interface_name: &str,
    enumerator_name: &str,
    form_factor: Option<u32>,
) -> (AudioDeviceType, AudioTransport) {
    let enum_upper = enumerator_name.trim().to_ascii_uppercase();
    let combined = format!("{friendly_name} {device_desc} {interface_name}").to_ascii_lowercase();

    let is_bluetooth = enum_upper.starts_with("BTH")
        || combined.contains("bluetooth")
        || combined.contains("hands-free")
        || combined.contains("a2dp")
        || combined.contains("ble audio")
        || combined.contains("bt audio");

    let is_wireless = !is_bluetooth
        && (form_factor == Some(0) // RemoteNetworkDevice
            || combined.contains("wireless")
            || combined.contains("2.4g")
            || combined.contains("2.4 ghz")
            || combined.contains("lightspeed")
            || combined.contains("slipstream")
            || combined.contains("airplay")
            || combined.contains("chromecast")
            || combined.contains("wi-fi")
            || combined.contains("sonos")
            || combined.contains("dongle"));

    let transport = if is_bluetooth {
        AudioTransport::Bluetooth
    } else if is_wireless {
        AudioTransport::Wireless
    } else {
        AudioTransport::Wired
    };

    let device_type = infer_device_type(&combined, form_factor);
    (device_type, transport)
}

fn infer_device_type(text: &str, form_factor: Option<u32>) -> AudioDeviceType {
    if text.contains("earbud")
        || text.contains("airpods")
        || text.contains("galaxy buds")
        || text.contains("buds")
        || text.contains("in-ear")
        || text.contains("earpods")
        || text.contains("wf-1000")
        || text.contains("tws")
    {
        return AudioDeviceType::Earbuds;
    }

    match form_factor {
        Some(0) => AudioDeviceType::Speaker, // RemoteNetworkDevice
        Some(2) | Some(7) | Some(8) => AudioDeviceType::Dac, // LineLevel, UnknownDigitalPassthrough, SPDIF
        Some(3) => AudioDeviceType::Headphones,
        Some(5) => AudioDeviceType::Headset,
        Some(6) => AudioDeviceType::Handset,
        Some(9) => AudioDeviceType::Monitor, // DigitalAudioDisplayDevice (HDMI / DisplayPort)
        Some(1) => {
            // Windows sometimes marks USB headphones/HDMI monitors as Speakers unless overridden.
            if text.contains("headset") {
                AudioDeviceType::Headset
            } else if text.contains("headphone") || text.contains("earphone") {
                AudioDeviceType::Headphones
            } else if text.contains("hdmi")
                || text.contains("displayport")
                || text.contains("monitor")
            {
                AudioDeviceType::Monitor
            } else if text.contains("dac")
                || text.contains("s/pdif")
                || text.contains("spdif")
                || text.contains("optical")
            {
                AudioDeviceType::Dac
            } else {
                AudioDeviceType::Speaker
            }
        }
        _ => {
            if text.contains("headset") {
                AudioDeviceType::Headset
            } else if text.contains("headphone") || text.contains("earphone") {
                AudioDeviceType::Headphones
            } else if text.contains("hdmi")
                || text.contains("displayport")
                || text.contains("monitor")
                || text.contains("television")
                || text.contains("tv")
            {
                AudioDeviceType::Monitor
            } else if text.contains("dac")
                || text.contains("s/pdif")
                || text.contains("spdif")
                || text.contains("line out")
                || text.contains("optical")
            {
                AudioDeviceType::Dac
            } else if text.contains("handset") {
                AudioDeviceType::Handset
            } else if text.contains("speaker")
                || text.contains("soundbar")
                || text.contains("realtek")
            {
                AudioDeviceType::Speaker
            } else {
                AudioDeviceType::Generic
            }
        }
    }
}

#[cfg(windows)]
mod win_impl {
    use super::*;
    use std::ffi::c_void;
    use std::mem::size_of;
    use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
    use windows::Win32::Foundation::{CloseHandle, HANDLE, PROPERTYKEY, RPC_E_CHANGED_MODE};
    use windows::Win32::Media::Audio::{
        DEVICE_STATE_ACTIVE, IMMDeviceEnumerator, MMDeviceEnumerator,
        PKEY_AudioEndpoint_FormFactor, eMultimedia, eRender,
    };
    use windows::Win32::System::Com::{
        CLSCTX_ALL, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree,
        CoUninitialize, STGM_READ,
    };
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::WinRT::RoGetActivationFactory;
    use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
    use windows::core::{GUID, HRESULT, HSTRING, IUnknown, Interface, PWSTR};

    const PKEY_DEVICE_DESC: PROPERTYKEY = PROPERTYKEY {
        fmtid: GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0),
        pid: 2,
    };
    const PKEY_DEVICE_ENUMERATOR_NAME: PROPERTYKEY = PROPERTYKEY {
        fmtid: GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0),
        pid: 24,
    };
    const PKEY_DEVICE_INTERFACE_FRIENDLY_NAME: PROPERTYKEY = PROPERTYKEY {
        fmtid: GUID::from_u128(0x026e516e_b814_414b_83cd_856d6fef4822),
        pid: 2,
    };

    /// Win10 21H2+ / Win11 & Win10 RS4+ internal WinRT audio policy interface UUIDs.
    const IID_AUDIO_POLICY_21H2: GUID = GUID::from_u128(0xab3d4648_e242_459f_b02f_541c70306324);
    const IID_AUDIO_POLICY_RS4: GUID = GUID::from_u128(0x2a59116d_6c4f_45e0_a74f_707e3fef9258);
    const SET_PERSISTED_ENDPOINT_SLOT: usize = 25;
    const GET_PERSISTED_ENDPOINT_SLOT: usize = 26;
    /// eRender, for the eConsole and eMultimedia roles.
    const RENDER_FLOW: u32 = 0;
    const RENDER_ROLES: [u32; 2] = [0, 1];

    struct ComGuard(bool);

    impl ComGuard {
        fn init() -> Result<Self, String> {
            let hr = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
            if hr == RPC_E_CHANGED_MODE {
                Ok(Self(false))
            } else if hr.is_ok() {
                Ok(Self(true))
            } else {
                Err(format!("COM initialization failed: {hr:?}"))
            }
        }
    }

    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    struct HandleGuard(HANDLE);

    impl Drop for HandleGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }

    fn read_device_id(raw: PWSTR) -> Option<String> {
        if raw.is_null() {
            return None;
        }
        let value = unsafe { raw.to_string().ok() };
        unsafe { CoTaskMemFree(Some(raw.0 as *const c_void)) };
        value
    }

    fn read_prop_string(store: &IPropertyStore, key: &PROPERTYKEY) -> String {
        unsafe {
            store
                .GetValue(key)
                .ok()
                .map(|pv| pv.to_string())
                .unwrap_or_default()
        }
    }

    fn read_prop_u32(store: &IPropertyStore, key: &PROPERTYKEY) -> Option<u32> {
        unsafe {
            let pv = store.GetValue(key).ok()?;
            u32::try_from(&pv)
                .ok()
                .or_else(|| pv.to_string().trim().parse::<u32>().ok())
        }
    }

    pub fn list_render_devices() -> Result<Vec<AudioOutputDevice>, String> {
        let _com = ComGuard::init()?;
        let enumerator: IMMDeviceEnumerator =
            unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }
                .map_err(|e| format!("Failed creating MMDeviceEnumerator: {e}"))?;

        let default_id = unsafe { enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia) }
            .ok()
            .and_then(|dev| unsafe { dev.GetId().ok() })
            .and_then(read_device_id);

        let collection = unsafe { enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) }
            .map_err(|e| format!("Failed enumerating playback devices: {e}"))?;
        let count = unsafe { collection.GetCount() }
            .map_err(|e| format!("Failed counting playback devices: {e}"))?;

        let mut devices = Vec::with_capacity(count as usize);
        for index in 0..count {
            let Ok(device) = (unsafe { collection.Item(index) }) else {
                continue;
            };
            let Some(id) = (unsafe { device.GetId().ok() }).and_then(read_device_id) else {
                continue;
            };

            let (friendly_name, device_desc, interface_name, enumerator_name, form_factor) =
                match unsafe { device.OpenPropertyStore(STGM_READ) } {
                    Ok(store) => (
                        read_prop_string(&store, &PKEY_Device_FriendlyName),
                        read_prop_string(&store, &PKEY_DEVICE_DESC),
                        read_prop_string(&store, &PKEY_DEVICE_INTERFACE_FRIENDLY_NAME),
                        read_prop_string(&store, &PKEY_DEVICE_ENUMERATOR_NAME),
                        read_prop_u32(&store, &PKEY_AudioEndpoint_FormFactor),
                    ),
                    Err(_) => (
                        String::new(),
                        String::new(),
                        String::new(),
                        String::new(),
                        None,
                    ),
                };

            let name = if !friendly_name.trim().is_empty() {
                friendly_name.trim().to_string()
            } else if !device_desc.trim().is_empty() {
                device_desc.trim().to_string()
            } else {
                "Audio Output".to_string()
            };

            let (device_type, transport) = classify_audio_device(
                &name,
                &device_desc,
                &interface_name,
                &enumerator_name,
                form_factor,
            );
            let is_default = default_id.as_deref() == Some(id.as_str());
            let description = if !device_desc.trim().is_empty() {
                device_desc.trim().to_string()
            } else if !interface_name.trim().is_empty() {
                interface_name.trim().to_string()
            } else {
                name.clone()
            };

            devices.push(AudioOutputDevice {
                id,
                name,
                description,
                device_type,
                transport,
                is_default,
            });
        }

        devices.sort_by(|a, b| {
            b.is_default
                .cmp(&a.is_default)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        Ok(devices)
    }

    /// The name of a device that may be switched off or unplugged right now.
    pub fn device_name(id: &str) -> Option<String> {
        let _com = ComGuard::init().ok()?;
        let enumerator: IMMDeviceEnumerator =
            unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }.ok()?;
        let device = unsafe { enumerator.GetDevice(&HSTRING::from(id)) }.ok()?;
        let store = unsafe { device.OpenPropertyStore(STGM_READ) }.ok()?;
        let name = read_prop_string(&store, &PKEY_Device_FriendlyName);
        Some(name.trim().to_string()).filter(|name| !name.is_empty())
    }

    pub fn process_tree_pids() -> Vec<u32> {
        let root_pid = std::process::id();
        let Ok(snapshot) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
            return vec![root_pid];
        };
        let _guard = HandleGuard(snapshot);

        let mut children_map: HashMap<u32, Vec<u32>> = HashMap::new();
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };

        if unsafe { Process32FirstW(snapshot, &mut entry) }.is_ok() {
            loop {
                children_map
                    .entry(entry.th32ParentProcessID)
                    .or_default()
                    .push(entry.th32ProcessID);
                if unsafe { Process32NextW(snapshot, &mut entry) }.is_err() {
                    break;
                }
            }
        }

        let mut result = Vec::new();
        let mut seen = HashSet::new();
        let mut queue = VecDeque::from([root_pid]);
        while let Some(pid) = queue.pop_front() {
            if !seen.insert(pid) {
                continue;
            }
            result.push(pid);
            if let Some(children) = children_map.get(&pid) {
                for &child in children {
                    if !seen.contains(&child) {
                        queue.push_back(child);
                    }
                }
            }
        }
        result
    }

    pub fn can_route_per_app() -> bool {
        let Ok(_com) = ComGuard::init() else {
            return false;
        };
        acquire_audio_policy_factory().is_some()
    }

    /// Holds an AddRef'd `IAudioPolicyConfigFactory` pointer implementing slots 25 and 26.
    struct PolicyFactoryPtr(*mut c_void);

    impl Drop for PolicyFactoryPtr {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // Reconstruct `IUnknown` once to decrement the COM reference count cleanly.
                let _ = unsafe { IUnknown::from_raw(self.0) };
            }
        }
    }

    impl PolicyFactoryPtr {
        fn slot(&self, index: usize) -> *const c_void {
            unsafe { *(*(self.0 as *const *const *const c_void)).add(index) }
        }

        /// Points an app at a device, or back at Windows' choice for an empty
        /// string: in the WinRT ABI an HSTRING is a single pointer, null when empty.
        fn set_endpoint(&self, pid: u32, role: u32, device: &HSTRING) -> HRESULT {
            type SetPersistedEndpointFn =
                unsafe extern "system" fn(*mut c_void, u32, u32, u32, *mut c_void) -> HRESULT;
            unsafe {
                let set: SetPersistedEndpointFn =
                    std::mem::transmute(self.slot(SET_PERSISTED_ENDPOINT_SLOT));
                set(
                    self.0,
                    pid,
                    RENDER_FLOW,
                    role,
                    std::mem::transmute_copy(device),
                )
            }
        }

        /// The device an app is pointed at, if any.
        fn endpoint(&self, pid: u32, role: u32) -> Option<String> {
            type GetPersistedEndpointFn =
                unsafe extern "system" fn(*mut c_void, u32, u32, u32, *mut HSTRING) -> HRESULT;
            let mut device = HSTRING::new();
            let read = unsafe {
                let get: GetPersistedEndpointFn =
                    std::mem::transmute(self.slot(GET_PERSISTED_ENDPOINT_SLOT));
                get(self.0, pid, RENDER_FLOW, role, &mut device)
            };
            (read.is_ok() && !device.is_empty()).then(|| device.to_string())
        }
    }

    fn acquire_audio_policy_factory() -> Option<PolicyFactoryPtr> {
        let class_id = HSTRING::from("Windows.Media.Internal.AudioPolicyConfig");
        let factory: IUnknown = unsafe { RoGetActivationFactory(&class_id) }.ok()?;
        let vtbl = unsafe { &*(factory.vtable() as *const windows::core::IUnknown_Vtbl) };

        for iid in [&IID_AUDIO_POLICY_21H2, &IID_AUDIO_POLICY_RS4] {
            let mut ptr: *mut c_void = std::ptr::null_mut();
            let hr = unsafe { (vtbl.QueryInterface)(factory.as_raw(), iid, &mut ptr) };
            if hr.is_ok() && !ptr.is_null() {
                return Some(PolicyFactoryPtr(ptr));
            }
        }
        None
    }

    const DEVINTERFACE_AUDIO_RENDER_GUID: &str = "{e6327cad-dcec-4949-ae8a-991e976a79d2}";

    pub fn to_winrt_render_device_id(mmdevice_id: &str) -> String {
        let trimmed = mmdevice_id.trim();
        if trimmed.starts_with(r"\\?\SWD#MMDEVAPI#") {
            trimmed.to_string()
        } else {
            format!(r"\\?\SWD#MMDEVAPI#{trimmed}#{DEVINTERFACE_AUDIO_RENDER_GUID}")
        }
    }

    /// Clears Windows' per-app setting for the processes it points at this
    /// device. One the user made for another device is left alone.
    pub fn clear_endpoint(pids: &[u32], device_id: &str) {
        let Ok(_com) = ComGuard::init() else {
            return;
        };
        let Some(policy) = acquire_audio_policy_factory() else {
            return;
        };
        let ours = to_winrt_render_device_id(device_id);
        for &pid in pids {
            for role in RENDER_ROLES {
                if policy
                    .endpoint(pid, role)
                    .is_some_and(|current| current.eq_ignore_ascii_case(&ours))
                {
                    let _ = policy.set_endpoint(pid, role, &HSTRING::new());
                }
            }
        }
    }

    pub fn apply_endpoint(pids: &[u32], device_id: Option<&str>) -> Result<(), String> {
        let _com = ComGuard::init()?;
        let policy = acquire_audio_policy_factory().ok_or_else(|| {
            "Per-app audio device routing is unavailable on this Windows version.".to_string()
        })?;
        let device = device_id
            .map(to_winrt_render_device_id)
            .map(HSTRING::from)
            .unwrap_or_default();

        let mut last_err: Option<HRESULT> = None;
        let mut applied_any = false;
        for &pid in pids {
            for role in RENDER_ROLES {
                let hr = policy.set_endpoint(pid, role, &device);
                if hr.is_ok() {
                    applied_any = true;
                } else {
                    last_err = Some(hr);
                }
            }
        }

        if applied_any {
            Ok(())
        } else {
            Err(format!(
                "Windows refused changing Sonora's audio stream ({:?}).",
                last_err
            ))
        }
    }
}

fn list_render_devices() -> Result<Vec<AudioOutputDevice>, String> {
    #[cfg(windows)]
    {
        win_impl::list_render_devices()
    }
    #[cfg(not(windows))]
    {
        Ok(vec![AudioOutputDevice {
            id: "default".to_string(),
            name: "System Default Output".to_string(),
            description: "Desktop default audio device".to_string(),
            device_type: AudioDeviceType::Speaker,
            transport: AudioTransport::Wired,
            is_default: true,
        }])
    }
}

fn sonora_process_tree_pids() -> Vec<u32> {
    #[cfg(windows)]
    {
        win_impl::process_tree_pids()
    }
    #[cfg(not(windows))]
    {
        vec![std::process::id()]
    }
}

fn can_route_per_app() -> bool {
    #[cfg(windows)]
    {
        win_impl::can_route_per_app()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

fn apply_endpoint_to_pids(pids: &[u32], device_id: Option<&str>) -> Result<(), String> {
    #[cfg(windows)]
    {
        win_impl::apply_endpoint(pids, device_id)
    }
    #[cfg(not(windows))]
    {
        let _ = (pids, device_id);
        Err("Per-app audio output steering is supported on Windows builds only.".to_string())
    }
}

/// Takes back what Windows' per-app setting does for this device.
fn clear_windows_route(device_id: &str) {
    #[cfg(windows)]
    win_impl::clear_endpoint(&sonora_process_tree_pids(), device_id);
    #[cfg(not(windows))]
    let _ = device_id;
}

fn device_name(device_id: &str) -> Option<String> {
    #[cfg(windows)]
    {
        win_impl::device_name(device_id)
    }
    #[cfg(not(windows))]
    {
        let _ = device_id;
        None
    }
}

fn build_snapshot(
    devices: Vec<AudioOutputDevice>,
    selected: Option<String>,
) -> AudioOutputSnapshot {
    let selected_valid = selected.filter(|id| devices.iter().any(|d| d.id == *id));
    let default_id = devices.iter().find(|d| d.is_default).map(|d| d.id.clone());
    let effective_device_id = selected_valid.clone().or(default_id);
    AudioOutputSnapshot {
        devices,
        selected_device_id: selected_valid,
        effective_device_id,
        can_route_per_app: can_route_per_app(),
    }
}

#[tauri::command]
pub fn get_audio_output_devices(
    state: tauri::State<'_, AudioOutputState>,
) -> Result<AudioOutputSnapshot, String> {
    Ok(state.snapshot(list_render_devices()?))
}

#[tauri::command]
pub async fn set_audio_output_device<R: Runtime>(
    app: AppHandle<R>,
    device_id: Option<String>,
) -> Result<AudioOutputSnapshot, String> {
    // Waits for the page, which answers through the main thread.
    tauri::async_runtime::spawn_blocking(move || choose_device(&app, device_id))
        .await
        .map_err(|e| format!("Switching the audio output device failed: {e}"))?
}

fn choose_device<R: Runtime>(
    app: &AppHandle<R>,
    device_id: Option<String>,
) -> Result<AudioOutputSnapshot, String> {
    let normalized = device_id.and_then(|id| {
        let trimmed = id.trim();
        if trimmed.is_empty() || trimmed == "default" {
            None
        } else {
            Some(trimmed.to_string())
        }
    });

    let devices = list_render_devices()?;
    // A device that is switched off can be chosen too, such as the one from
    // last time when Sonora starts. It is used once it connects.
    let name = match &normalized {
        Some(id) => Some(
            devices
                .iter()
                .find(|device| device.id == *id)
                .map(|device| device.name.clone())
                .or_else(|| device_name(id))
                .ok_or("Selected audio output device is no longer connected.")?,
        ),
        None => None,
    };

    let state = app.state::<AudioOutputState>();
    // Waits for a change or background re-check that is mid-way, so it cannot
    // apply the old device after this one.
    let _routing = state
        .routing
        .lock()
        .map_err(|_| "Audio output state lock poisoned".to_string())?;
    state.route(app, normalized.as_deref(), name.as_deref())?;
    state.remember(normalized, name);
    Ok(state.snapshot(devices))
}

/// Tells a page that has just loaded which device was chosen: it starts out on
/// the default one. Waits for the page, so it is kept off the main thread.
pub fn resend_choice<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<AudioOutputState>();
    let Ok(_routing) = state.routing.lock() else {
        return;
    };
    let chosen = |value: &Mutex<Option<String>>| value.lock().ok().and_then(|v| v.clone());
    let (Some(id), Some(name)) = (
        chosen(&state.selected_device_id),
        chosen(&state.selected_name),
    ) else {
        return;
    };
    if let Err(error) = state.route(app, Some(&id), Some(&name)) {
        log::warn!("could not play on the chosen audio device: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claims_a_process_tree_check_only_with_a_chosen_device_and_at_most_every_interval() {
        let state = AudioOutputState::default();
        assert!(
            !state.claim_tree_scan(),
            "nothing to route to the system default"
        );

        *state.selected_device_id.lock().unwrap() = Some("device".into());
        assert!(state.claim_tree_scan());
        assert!(
            !state.claim_tree_scan(),
            "a second report within the interval skips the scan"
        );

        *state.last_tree_scan.lock().unwrap() = Some(Instant::now() - TREE_RESCAN_INTERVAL);
        assert!(state.claim_tree_scan());
    }

    #[test]
    fn classifies_wired_wireless_and_bluetooth_device_combinations() {
        assert_eq!(
            classify_audio_device(
                "WH-1000XM5 Stereo",
                "Headphones",
                "Bluetooth Audio",
                "BTHENUM",
                Some(3),
            ),
            (AudioDeviceType::Headphones, AudioTransport::Bluetooth)
        );
        assert_eq!(
            classify_audio_device(
                "Galaxy Buds2 Pro Stereo",
                "Headset Earphone",
                "Bluetooth",
                "BTHENUM",
                Some(3),
            ),
            (AudioDeviceType::Earbuds, AudioTransport::Bluetooth)
        );
        assert_eq!(
            classify_audio_device(
                "JBL Flip 6 Stereo",
                "Speakers",
                "Bluetooth Audio",
                "BTHHFENUM",
                Some(1),
            ),
            (AudioDeviceType::Speaker, AudioTransport::Bluetooth)
        );
        assert_eq!(
            classify_audio_device(
                "HyperX Cloud Alpha Wireless",
                "USB Audio Device",
                "HyperX Wireless Dongle",
                "USB",
                Some(5),
            ),
            (AudioDeviceType::Headset, AudioTransport::Wireless)
        );
        assert_eq!(
            classify_audio_device(
                "Headphones (Realtek(R) Audio)",
                "Realtek High Definition Audio",
                "Realtek",
                "HDAUDIO",
                Some(3),
            ),
            (AudioDeviceType::Headphones, AudioTransport::Wired)
        );
        assert_eq!(
            classify_audio_device(
                "Speakers (Realtek(R) Audio)",
                "Speakers",
                "Realtek",
                "HDAUDIO",
                Some(1),
            ),
            (AudioDeviceType::Speaker, AudioTransport::Wired)
        );
        assert_eq!(
            classify_audio_device(
                "DELL U2723QE (NVIDIA High Definition Audio)",
                "NVIDIA High Definition Audio",
                "HDMI",
                "HDAUDIO",
                Some(9),
            ),
            (AudioDeviceType::Monitor, AudioTransport::Wired)
        );
        assert_eq!(
            classify_audio_device(
                "S/PDIF Interface (FiiO USB DAC)",
                "FiiO K3",
                "USB Audio",
                "USB",
                Some(8),
            ),
            (AudioDeviceType::Dac, AudioTransport::Wired)
        );
    }

    #[test]
    fn falls_back_to_system_default_when_saved_device_is_disconnected() {
        let devices = vec![AudioOutputDevice {
            id: "dev-speakers".into(),
            name: "Speakers".into(),
            description: "Realtek".into(),
            device_type: AudioDeviceType::Speaker,
            transport: AudioTransport::Wired,
            is_default: true,
        }];

        let snap = build_snapshot(devices, Some("dev-disconnected-bt".into()));
        assert_eq!(snap.selected_device_id, None);
        assert_eq!(snap.effective_device_id.as_deref(), Some("dev-speakers"));
    }

    #[test]
    fn remembers_the_chosen_device_while_it_is_switched_off() {
        let device = |id: &str, name: &str, is_default: bool| AudioOutputDevice {
            id: id.into(),
            name: name.into(),
            description: String::new(),
            device_type: AudioDeviceType::Generic,
            transport: AudioTransport::Wired,
            is_default,
        };
        let speakers = || device("dev-speakers", "Speakers", true);
        let earbuds = |id: &str| device(id, "Earbuds", false);
        let state = AudioOutputState::default();
        assert!(!state.has_choice());
        state.remember(Some("dev-earbuds".into()), Some("Earbuds".into()));

        let connected = state.snapshot(vec![speakers(), earbuds("dev-earbuds")]);
        assert_eq!(connected.selected_device_id.as_deref(), Some("dev-earbuds"));
        // Looking while the earbuds are off used to make Sonora forget them.
        let off = state.snapshot(vec![speakers()]);
        assert_eq!(off.selected_device_id, None);
        assert_eq!(off.effective_device_id.as_deref(), Some("dev-speakers"));
        assert!(state.has_choice());
        let back = state.snapshot(vec![speakers(), earbuds("dev-earbuds")]);
        assert_eq!(back.selected_device_id.as_deref(), Some("dev-earbuds"));
        // Windows gave them a new id, as it does for some Bluetooth devices.
        let renewed = state.snapshot(vec![speakers(), earbuds("dev-earbuds-2")]);
        assert_eq!(renewed.selected_device_id.as_deref(), Some("dev-earbuds-2"));

        state.remember(None, None);
        let default = state.snapshot(vec![speakers(), earbuds("dev-earbuds")]);
        assert_eq!(default.selected_device_id, None);
    }

    #[cfg(windows)]
    #[test]
    fn finds_the_name_of_a_device_by_its_id() {
        for device in list_render_devices().expect("enumerate Windows playback endpoints") {
            assert_eq!(device_name(&device.id), Some(device.name));
        }
        assert_eq!(device_name("{0.0.0.00000000}.{not-a-device}"), None);
    }

    #[cfg(windows)]
    #[test]
    fn windows_audio_enumeration_and_process_tree_work_without_crashing() {
        let pids = sonora_process_tree_pids();
        assert!(pids.contains(&std::process::id()));
        let devices = list_render_devices().expect("enumerate Windows playback endpoints");
        let can_route = can_route_per_app();
        if can_route && let Some(first) = devices.first() {
            let swd = win_impl::to_winrt_render_device_id(&first.id);
            assert!(swd.starts_with(r"\\?\SWD#MMDEVAPI#"));
            apply_endpoint_to_pids(&[std::process::id()], Some(&first.id)).expect(
                "SetPersistedDefaultAudioEndpoint should accept WinRT SWD render device ID",
            );
            apply_endpoint_to_pids(&[std::process::id()], None).expect(
                "SetPersistedDefaultAudioEndpoint should clear override back to system default",
            );
        }
    }
}
