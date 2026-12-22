// No console window on Windows in release builds, nor in Beluga Dev (build.rs).
#![cfg_attr(any(not(debug_assertions), beluga_dev), windows_subsystem = "windows")]

fn main() {
    beluga_mac_lib::run();
}
