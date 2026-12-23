#![cfg_attr(windows, windows_subsystem = "windows")]
mod config;
mod funnel;
mod guard;
mod gui;
mod net;
mod party;
mod storage;
mod sync;
mod tray;
fn main() {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if !args.is_empty() {
        if let Err(e) = config::cli(&args) {
            eprintln!("{e:#}");
            std::process::exit(1);
        }
    } else if let Err(e) = gui::run() {
        rfd::MessageDialog::new()
            .set_title("Twinframe could not start")
            .set_description(format!("{e:#}"))
            .set_level(rfd::MessageLevel::Error)
            .show();
    }
}
