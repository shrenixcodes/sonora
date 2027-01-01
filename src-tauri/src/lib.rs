use tauri::{Emitter, Manager, WindowEvent};

mod audio_devices;
mod commands;
mod discord;
mod page_output;
mod shared_profile;
mod taskbar;
#[cfg(windows)]
mod taskbar_icons;
mod updater;
mod webview_memory;
mod window_mode;
mod ytm;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    env_logger::init();

    tauri::Builder::default()
        // Registered first so a second launch exits before it builds anything.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            window_mode::bring_to_front(app);
        }))
        .plugin(tauri_plugin_shell::init())
        .manage(audio_devices::AudioOutputState::default())
        .manage(window_mode::FloatingRegions::default())
        .manage(ytm::AccountState::default())
        .manage(discord::DiscordRpcState::default())
        .invoke_handler(tauri::generate_handler![
            commands::get_app_info,
            commands::get_platform_info,
            updater::check_for_updates,
            updater::install_update,
            audio_devices::get_audio_output_devices,
            audio_devices::set_audio_output_device,
            discord::discord_set_activity,
            discord::discord_clear_activity,
            taskbar::set_taskbar_buttons,
            ytm::ytm_report,
            ytm::ytm_control,
            ytm::ytm_set_signin_visible,
            ytm::ytm_sign_out,
            ytm::ytm_request,
            ytm::ytm_response,
            window_mode::set_floating_regions,
            window_mode::present_main_window,
            window_mode::follow_cursor_to_monitor,
            window_mode::settle_restored_window,
        ])
        .setup(|app| {
            log::info!("Sonora v{} starting", app.package_info().version);

            // Both windows share one WebView2 engine; the YouTube Music sign-in
            // is moved into it before either starts (shared_profile.rs).
            let shared = shared_profile::prepare(
                &app.path().app_local_data_dir()?,
                &app.path().app_data_dir()?,
            );
            let main = app
                .config()
                .app
                .windows
                .iter()
                .find(|window| window.label == "main")
                .ok_or("the main window is missing from tauri.conf.json")?
                .clone();
            tauri::WebviewWindowBuilder::from_config(app.handle(), &main)?.build()?;
            ytm::create_window(app.handle(), shared)?;
            window_mode::start_click_through_sampler(app.handle());
            if let Some(window) = app.get_webview_window("main") {
                window_mode::install_window_state_handler(&window);
                taskbar::install(&window);
                if let Some(icon) = app.default_window_icon() {
                    let _ = window.set_icon(icon.clone());
                }
            }
            window_mode::show_main_window_if_frontend_stalls(app.handle());

            #[cfg(debug_assertions)]
            {
                if let Some(window) = app.get_webview_window("main") {
                    window.open_devtools();
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| match (window.label(), event) {
            // Closing the sign-in window only hides it; playback lives there.
            (ytm::YTM_LABEL, WindowEvent::CloseRequested { api, .. }) => {
                api.prevent_close();
                // Also puts the page back on its low memory target.
                let _ = ytm::ytm_set_signin_visible(window.app_handle().clone(), false);
            }
            // The hidden YouTube Music window would otherwise keep the app alive.
            ("main", WindowEvent::Destroyed) => window.app_handle().exit(0),
            // When the main window loses focus (such as when minimized), ensure click-through is disabled
            // so taskbar restoration and window focus work reliably.
            ("main", WindowEvent::Focused(focused)) => {
                if !focused {
                    let _ = window.set_ignore_cursor_events(false);
                }
                let _ = window.emit("sonora://focus", *focused);
            }
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("error while running Sonora");
}
