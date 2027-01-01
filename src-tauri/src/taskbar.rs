//! Like, Previous, Play/Pause, Next and Repeat under Sonora's preview on the taskbar.
//!
//! The interface says what the buttons should show (src/lib/taskbar.ts) and is
//! told which one was pressed. Windows only takes the buttons once it has made
//! the window's taskbar button, which it announces with a message of its own,
//! and again whenever it makes a new one, such as after Explorer restarts.

use serde::Deserialize;
use tauri::{AppHandle, Runtime, WebviewWindow};

/// As `RepeatMode` in src/types/music.ts.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Repeat {
    #[default]
    Off,
    All,
    One,
}

/// What the buttons show, as the interface last said.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskbarButtons {
    has_track: bool,
    is_liked: bool,
    is_playing: bool,
    /// False during an ad, which has to play out.
    can_skip: bool,
    repeat: Repeat,
}

#[tauri::command]
pub fn set_taskbar_buttons<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    buttons: TaskbarButtons,
) -> Result<(), String> {
    app.run_on_main_thread(move || show(&window, buttons))
        .map_err(|error| error.to_string())
}

#[cfg(windows)]
pub use native::install;
#[cfg(windows)]
use native::show;

#[cfg(not(windows))]
fn show<R: Runtime>(_window: &WebviewWindow<R>, _buttons: TaskbarButtons) {}

#[cfg(not(windows))]
pub fn install<R: Runtime>(_window: &WebviewWindow<R>) {}

#[cfg(windows)]
mod native {
    use std::cell::RefCell;
    use std::rc::Rc;
    use std::sync::OnceLock;

    use tauri::{Emitter, Runtime, WebviewWindow};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance};
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW};
    use windows::Win32::UI::HiDpi::GetDpiForWindow;
    use windows::Win32::UI::Shell::{
        DefSubclassProc, ITaskbarList3, SetWindowSubclass, THB_FLAGS, THB_ICON, THB_TOOLTIP,
        THBF_DISABLED, THBF_ENABLED, THBN_CLICKED, THUMBBUTTON, TaskbarList,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateIcon, DestroyIcon, HICON, RegisterWindowMessageW, WM_COMMAND, WM_DPICHANGED,
        WM_SETTINGCHANGE,
    };
    use windows::core::w;

    use super::{Repeat, TaskbarButtons};
    use crate::taskbar_icons::{Glyph, draw};

    /// Told apart from the window state handler in window_mode.rs.
    const SUBCLASS_ID: usize = 2;
    const PRESSED_EVENT: &str = "sonora://taskbar-button";

    static BUTTON_CREATED: OnceLock<u32> = OnceLock::new();
    static PRESSED: OnceLock<Box<dyn Fn(&'static str) + Send + Sync>> = OnceLock::new();

    /// Only ever used on the thread the window belongs to. Windows may deliver
    /// another message in the middle of a taskbar call, so what a call needs is
    /// copied out first rather than borrowed while it runs.
    #[derive(Default)]
    struct Taskbar {
        /// Set once Windows has made the window's taskbar button.
        list: Option<ITaskbarList3>,
        icons: Option<Rc<Icons>>,
        buttons: TaskbarButtons,
    }

    thread_local! {
        static TASKBAR: RefCell<Taskbar> = RefCell::default();
    }

    /* -- Buttons ------------------------------------------------------------ */

    /// A button as shown. Its place in `row` is its id, and its name in `NAMES`.
    #[derive(Debug, PartialEq, Eq)]
    pub(super) struct Button {
        pub glyph: Glyph,
        pub tooltip: &'static str,
        pub enabled: bool,
    }

    /// What `PRESSED_EVENT` reports, in the order of `row`.
    pub(super) const NAMES: [&str; 5] = ["like", "previous", "play-pause", "next", "repeat"];

    pub(super) fn row(buttons: TaskbarButtons) -> [Button; 5] {
        let button = |glyph, tooltip, enabled| Button {
            glyph,
            tooltip,
            enabled: enabled && buttons.has_track,
        };
        [
            if buttons.is_liked {
                button(Glyph::Liked, "Unlike", true)
            } else {
                button(Glyph::Like, "Like", true)
            },
            button(Glyph::Previous, "Previous", buttons.can_skip),
            if buttons.is_playing {
                button(Glyph::Pause, "Pause", true)
            } else {
                button(Glyph::Play, "Play", true)
            },
            button(Glyph::Next, "Next", buttons.can_skip),
            match buttons.repeat {
                Repeat::Off => button(Glyph::RepeatOff, "Repeat: Off", true),
                Repeat::All => button(Glyph::RepeatAll, "Repeat: All", true),
                Repeat::One => button(Glyph::RepeatOne, "Repeat: One", true),
            },
        ]
    }

    /// The name of the button a window message says was pressed.
    pub(super) fn pressed_button(message: u32, wparam: usize) -> Option<&'static str> {
        let (id, notification) = (wparam & 0xFFFF, (wparam >> 16) & 0xFFFF);
        if message != WM_COMMAND || notification != THBN_CLICKED as usize {
            return None;
        }
        NAMES.get(id).copied()
    }

    fn native_button(id: usize, button: &Button, icons: &Icons) -> THUMBBUTTON {
        let mut native = THUMBBUTTON {
            dwMask: THB_ICON | THB_TOOLTIP | THB_FLAGS,
            iId: id as u32,
            hIcon: icons.get(button.glyph),
            dwFlags: if button.enabled {
                THBF_ENABLED
            } else {
                THBF_DISABLED
            },
            ..Default::default()
        };
        for (unit, target) in button.tooltip.encode_utf16().zip(&mut native.szTip) {
            *target = unit;
        }
        native
    }

    /* -- Icons -------------------------------------------------------------- */

    /// What the icons depend on; they are drawn again when it changes.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    struct Look {
        size: u32,
        light_taskbar: bool,
    }

    impl Look {
        fn of(hwnd: HWND) -> Self {
            // Safety: a live window; zero is returned for any other.
            let dpi = unsafe { GetDpiForWindow(hwnd) }.max(96);
            Self {
                size: 16 * dpi / 96,
                light_taskbar: taskbar_is_light(),
            }
        }
    }

    /// The taskbar has a theme of its own, apart from the one apps follow.
    fn taskbar_is_light() -> bool {
        let mut light = 0u32;
        let mut size = std::mem::size_of::<u32>() as u32;
        // Safety: the value is read into a u32 whose size is passed along.
        let read = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
                w!("SystemUsesLightTheme"),
                RRF_RT_REG_DWORD,
                None,
                Some(&mut light as *mut u32 as *mut _),
                Some(&mut size),
            )
        };
        read.is_ok() && light != 0
    }

    struct Icon(HICON);

    impl Drop for Icon {
        fn drop(&mut self) {
            // Safety: created in `Icons::draw` and owned by this value alone.
            let _ = unsafe { DestroyIcon(self.0) };
        }
    }

    struct Icons {
        look: Look,
        icons: Vec<Icon>,
    }

    impl Icons {
        fn draw(look: Look) -> windows::core::Result<Self> {
            let size = look.size;
            let color = if look.light_taskbar {
                [0x1B; 3]
            } else {
                [0xFF; 3]
            };
            // One bit per pixel in rows of whole words. Left empty, as the
            // pixels carry their own transparency.
            let mask = vec![0u8; (size.div_ceil(16) * 2 * size) as usize];
            let icons = Glyph::ALL
                .iter()
                .map(|&glyph| {
                    let pixels = draw(glyph, size, color);
                    // Safety: both buffers hold `size` rows of `size` pixels.
                    unsafe {
                        CreateIcon(
                            None,
                            size as i32,
                            size as i32,
                            1,
                            32,
                            mask.as_ptr(),
                            pixels.as_ptr(),
                        )
                    }
                    .map(Icon)
                })
                .collect::<windows::core::Result<_>>()?;
            Ok(Self { look, icons })
        }

        fn get(&self, glyph: Glyph) -> HICON {
            self.icons[glyph as usize].0
        }
    }

    fn current_icons(hwnd: HWND) -> windows::core::Result<Rc<Icons>> {
        let look = Look::of(hwnd);
        let drawn = TASKBAR.with_borrow(|taskbar| taskbar.icons.clone());
        if let Some(icons) = drawn.filter(|icons| icons.look == look) {
            return Ok(icons);
        }
        let icons = Rc::new(Icons::draw(look)?);
        TASKBAR.with_borrow_mut(|taskbar| taskbar.icons = Some(icons.clone()));
        Ok(icons)
    }

    /* -- Talking to the taskbar --------------------------------------------- */

    fn native_row(hwnd: HWND) -> windows::core::Result<(Vec<THUMBBUTTON>, Rc<Icons>)> {
        let icons = current_icons(hwnd)?;
        let buttons = TASKBAR.with_borrow(|taskbar| taskbar.buttons);
        let native = row(buttons)
            .iter()
            .enumerate()
            .map(|(id, button)| native_button(id, button, &icons))
            .collect();
        Ok((native, icons))
    }

    /// Adds the buttons to a taskbar button Windows has just made.
    fn add(hwnd: HWND) -> windows::core::Result<()> {
        // The icons are kept until Windows has copied them.
        let (buttons, _icons) = native_row(hwnd)?;
        // Safety: COM runs on this thread, which the window belongs to.
        let list: ITaskbarList3 = unsafe {
            let list: ITaskbarList3 = CoCreateInstance(&TaskbarList, None, CLSCTX_INPROC_SERVER)?;
            list.HrInit()?;
            list.ThumbBarAddButtons(hwnd, &buttons)?;
            list
        };
        TASKBAR.with_borrow_mut(|taskbar| taskbar.list = Some(list));
        Ok(())
    }

    /// Brings buttons that were added before up to date.
    fn update(hwnd: HWND) -> windows::core::Result<()> {
        let Some(list) = TASKBAR.with_borrow(|taskbar| taskbar.list.clone()) else {
            return Ok(());
        };
        let (buttons, _icons) = native_row(hwnd)?;
        // Safety: as in `add`.
        unsafe { list.ThumbBarUpdateButtons(hwnd, &buttons) }
    }

    fn warn_on_error(result: windows::core::Result<()>) {
        if let Err(error) = result {
            log::warn!("could not show the taskbar preview buttons: {error}");
        }
    }

    pub fn show<R: Runtime>(window: &WebviewWindow<R>, buttons: TaskbarButtons) {
        TASKBAR.with_borrow_mut(|taskbar| taskbar.buttons = buttons);
        if let Ok(hwnd) = window.hwnd() {
            warn_on_error(update(hwnd));
        }
    }

    unsafe extern "system" fn on_message(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _id: usize,
        _data: usize,
    ) -> LRESULT {
        if let Some(name) = pressed_button(message, wparam.0) {
            if let Some(report) = PRESSED.get() {
                report(name);
            }
            return LRESULT(0);
        }
        if BUTTON_CREATED.get() == Some(&message) {
            warn_on_error(add(hwnd));
        } else if message == WM_SETTINGCHANGE || message == WM_DPICHANGED {
            let drawn = TASKBAR.with_borrow(|taskbar| taskbar.icons.as_ref().map(|i| i.look));
            if drawn.is_some_and(|look| look != Look::of(hwnd)) {
                warn_on_error(update(hwnd));
            }
        }
        unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
    }

    /// Call before the window is first shown, which is when Windows makes its
    /// taskbar button.
    pub fn install<R: Runtime>(window: &WebviewWindow<R>) {
        let Ok(hwnd) = window.hwnd() else {
            log::warn!("no window handle; the taskbar preview has no buttons");
            return;
        };
        let target = window.clone();
        let _ = PRESSED.set(Box::new(move |name| {
            let _ = target.emit(PRESSED_EVENT, name);
        }));
        // Safety: a constant name, and a subclass that lives as long as its window.
        let installed = unsafe {
            BUTTON_CREATED.get_or_init(|| RegisterWindowMessageW(w!("TaskbarButtonCreated")));
            SetWindowSubclass(hwnd, Some(on_message), SUBCLASS_ID, 0)
        };
        if !installed.as_bool() {
            log::warn!("could not listen for the taskbar preview buttons");
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::native::{Button, NAMES, pressed_button, row};
    use super::{Repeat, TaskbarButtons};
    use crate::taskbar_icons::Glyph;
    use windows::Win32::UI::Shell::THBN_CLICKED;
    use windows::Win32::UI::WindowsAndMessaging::{WM_COMMAND, WM_SIZE};

    const PLAYING: TaskbarButtons = TaskbarButtons {
        has_track: true,
        is_liked: false,
        is_playing: true,
        can_skip: true,
        repeat: Repeat::Off,
    };

    fn click(id: usize) -> usize {
        (THBN_CLICKED as usize) << 16 | id
    }

    #[test]
    fn reads_what_the_interface_sends() {
        let sent =
            r#"{"hasTrack":true,"isLiked":false,"isPlaying":true,"canSkip":true,"repeat":"off"}"#;
        assert_eq!(
            serde_json::from_str::<TaskbarButtons>(sent).unwrap(),
            PLAYING
        );
    }

    #[test]
    fn shows_what_a_press_would_do() {
        let [like, _, play_pause, ..] = row(PLAYING);
        assert_eq!((like.glyph, like.tooltip), (Glyph::Like, "Like"));
        assert_eq!(
            (play_pause.glyph, play_pause.tooltip),
            (Glyph::Pause, "Pause")
        );

        let [like, _, play_pause, ..] = row(TaskbarButtons {
            is_liked: true,
            is_playing: false,
            ..PLAYING
        });
        assert_eq!((like.glyph, like.tooltip), (Glyph::Liked, "Unlike"));
        assert_eq!(
            (play_pause.glyph, play_pause.tooltip),
            (Glyph::Play, "Play")
        );
    }

    #[test]
    fn repeat_shows_the_mode_it_is_in() {
        for (sent, glyph, tooltip) in [
            (r#""off""#, Glyph::RepeatOff, "Repeat: Off"),
            (r#""all""#, Glyph::RepeatAll, "Repeat: All"),
            (r#""one""#, Glyph::RepeatOne, "Repeat: One"),
        ] {
            let [.., repeat] = row(TaskbarButtons {
                repeat: serde_json::from_str(sent).unwrap(),
                ..PLAYING
            });
            assert_eq!((repeat.glyph, repeat.tooltip), (glyph, tooltip));
        }
    }

    #[test]
    fn skipping_waits_for_an_ad_to_end() {
        let enabled = row(TaskbarButtons {
            can_skip: false,
            ..PLAYING
        })
        .map(|button: Button| button.enabled);
        assert_eq!(enabled, [true, false, true, false, true]);
    }

    #[test]
    fn nothing_can_be_pressed_without_a_song() {
        let buttons = TaskbarButtons {
            has_track: false,
            ..PLAYING
        };
        assert!(row(buttons).iter().all(|button| !button.enabled));
    }

    #[test]
    fn only_a_click_on_one_of_the_buttons_counts() {
        for (id, name) in NAMES.into_iter().enumerate() {
            assert_eq!(pressed_button(WM_COMMAND, click(id)), Some(name));
        }
        assert_eq!(pressed_button(WM_COMMAND, click(NAMES.len())), None);
        assert_eq!(pressed_button(WM_COMMAND, 1), None);
        assert_eq!(pressed_button(WM_SIZE, click(0)), None);
    }
}
