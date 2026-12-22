//! The release channel this app was built for (BLG-1649): `BELUGA_CHANNEL=pre` at build time makes
//! Beluga Pre, which lives beside Beluga with its own bundle id (tauri.pre.conf.json), its own home
//! (~/.beluga-pre), its own links (beluga-pre://) and its own service, and never updates from GitHub.

/// The channel baked in at build time: "pre", or none for Beluga itself.
const BUILT: Option<&str> = option_env!("BELUGA_CHANNEL");

const fn same(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        if a[i] != b[i] {
            return false;
        }
        i += 1;
    }
    true
}

/// Beluga Pre, known while compiling (for constants such as the service's name).
pub const PRE: bool = match BUILT {
    Some(c) => same(c, "pre"),
    None => false,
};

pub fn is_pre() -> bool {
    PRE
}

/// The folder in the user's home: .beluga, or .beluga-pre.
pub fn home_name() -> &'static str {
    if is_pre() {
        ".beluga-pre"
    } else {
        ".beluga"
    }
}

/// Before anything reads them (first thing in `run`): the daemon and the core take the channel, and
/// its home unless one is set, from these variables.
pub fn apply_env() {
    if !is_pre() {
        return;
    }
    std::env::set_var("BELUGA_CHANNEL", "pre");
    let set = std::env::var_os("BELUGA_HOME").filter(|v| !v.is_empty());
    if set.is_none() {
        if let Some(home) = dirs::home_dir() {
            std::env::set_var("BELUGA_HOME", home.join(home_name()));
        }
    }
}

/// A link opened in this app, in the words the window and the core read: beluga-pre:// is beluga:// here.
pub fn normalize_link(url: &str) -> String {
    match url.strip_prefix("beluga-pre://") {
        Some(rest) => format!("beluga://{rest}"),
        None => url.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pre_link_reads_as_a_beluga_link() {
        assert_eq!(normalize_link("beluga-pre://factory#abc.def"), "beluga://factory#abc.def");
        assert_eq!(normalize_link("beluga://add#x"), "beluga://add#x");
    }
}
