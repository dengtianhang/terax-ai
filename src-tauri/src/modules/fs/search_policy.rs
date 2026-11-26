fn policy_space(c: char) -> bool {
    matches!(c, '\u{9}'..='\u{d}' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

fn boundary(tail: &str) -> bool {
    tail.chars()
        .next()
        .is_none_or(|c| c == '.' || c == ':' || policy_space(c))
}

fn secret_basename(base: &str) -> bool {
    let base = base.to_ascii_lowercase();
    if [
        ".env",
        "known_hosts",
        "authorized_keys",
        "htpasswd",
        ".netrc",
        "_netrc",
        "credentials",
        ".pgpass",
        ".npmrc",
        ".pypirc",
    ]
    .iter()
    .any(|prefix| base.strip_prefix(prefix).is_some_and(boundary))
    {
        return true;
    }
    if ["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"]
        .iter()
        .any(|prefix| {
            base.strip_prefix(prefix)
                .is_some_and(|tail| boundary(tail) || tail.starts_with(['_', '-']))
        })
    {
        return true;
    }
    if [
        ".pem",
        ".key",
        ".p12",
        ".pfx",
        ".asc",
        ".gpg",
        ".keystore",
        ".jks",
    ]
    .iter()
    .any(|ext| {
        base.match_indices(ext)
            .any(|(index, ext)| boundary(&base[index + ext.len()..]))
    }) {
        return true;
    }
    if [
        "secret.json",
        "secret.yaml",
        "secret.yml",
        "secret.toml",
        "secret.env",
        "secrets.json",
        "secrets.yaml",
        "secrets.yml",
        "secrets.toml",
        "secrets.env",
    ]
    .iter()
    .any(|prefix| base.strip_prefix(prefix).is_some_and(boundary))
    {
        return true;
    }
    ["serviceaccount", "service-account", "service_account"]
        .iter()
        .any(|prefix| {
            base.strip_prefix(prefix).is_some_and(|tail| {
                tail.match_indices(".json")
                    .any(|(index, ext)| boundary(&tail[index + ext.len()..]))
            })
        })
}

pub(super) fn check_readable(path: &str) -> bool {
    if path.is_empty()
        || path.chars().any(|c| c <= '\u{1f}')
        || secret_basename(path.rsplit(['/', '\\']).next().unwrap_or_default())
    {
        return false;
    }
    let normalized = path.replace('\\', "/");
    let normalized = normalized.strip_prefix("//?/").unwrap_or(&normalized);
    let normalized = if normalized.as_bytes().get(1) == Some(&b':') {
        &normalized[2..]
    } else {
        normalized
    };
    let comparison = normalized
        .split('/')
        .filter(|part| !part.is_empty())
        .map(|part| {
            part.split(':')
                .next()
                .unwrap_or_default()
                .trim_end_matches(|c| c == '.' || policy_space(c))
                .to_lowercase()
        })
        .collect::<Vec<_>>()
        .join("/");
    let comparison = format!("/{comparison}/");
    ![
        "/.ssh/",
        "/.gnupg/",
        "/.aws/",
        "/.azure/",
        "/.kube/",
        "/.docker/",
        "/.config/gh/",
        "/.config/git/",
        "/.config/gcloud/",
        "/.config/op/",
        "/.git/",
        "/.terraform.d/",
        "/library/keychains/",
        "/library/cookies/",
        "/etc/",
        "/private/etc/",
        "/proc/",
        "/sys/",
        "/var/db/",
        "/var/root/",
        "/private/var/db/",
        "/private/var/root/",
        "/appdata/roaming/microsoft/credentials/",
        "/appdata/local/microsoft/credentials/",
        "/appdata/roaming/gcloud/",
    ]
    .iter()
    .any(|dir| comparison.contains(dir))
}

#[cfg(test)]
mod tests {
    use super::check_readable;

    #[test]
    fn searchsafe_policy_matches_existing_read_boundary() {
        for path in [
            "",
            "a\0.txt",
            "/home/me/.env",
            "/home/me/.env.local",
            "C:\\Users\\me\\.ENV.",
            "C:\\Users\\me\\.env ",
            "C:\\Users\\me\\.env::$DATA",
            "/home/me/id_rsa.bak",
            "/home/me/id_rsa_old",
            "/home/me/id_ed25519-backup",
            "/home/me/id_rsa.pub",
            "/home/me/.aws/credentials",
            "/home/me/.npmrc",
            "/home/me/.pypirc",
            "/home/me/server.pem",
            "/home/me/server.key",
            "/home/me/cert.pfx",
            "/home/me/.ssh/config",
            "/home/me/.kube/config",
            "/home/me/repo/.git/config",
            "/etc/shadow",
            "/proc/self/environ",
            "/sys/class/dmi/id/product_uuid",
            "/private/etc/master.passwd",
            "\\\\?\\C:\\Users\\me\\.ssh\\id_rsa",
            "\\\\?\\UNC\\server\\share\\.SSH\\config",
            "\\\\server\\share\\.ssh\\config",
            "/Home/Me/.SSH/config",
            "/home/me/server.pem::$DATA",
            "/home/me/credentials.bak",
            "/home/me/secret.yml",
            "/home/me/service_account_prod.json",
            "C:/Users/me/.ssh. /config",
            "C:/Users/me/.config/gh:stream/hosts.yml",
            "/home/me/server.pem.backup",
            "/home/me/key.P12",
            "/home/me/key.asc",
            "/home/me/key.gpg",
            "/home/me/key.keystore",
            "/home/me/key.jks",
            "/home/me/known_hosts.old",
            "/home/me/authorized_keys",
            "/home/me/htpasswd",
            "/home/me/.netrc",
            "/home/me/_netrc",
            "/home/me/.pgpass",
            "/home/me/secrets.toml",
            "/home/me/service-account.json",
            "/home/me/.azure/config",
            "/home/me/.docker/config.json",
            "/home/me/.gnupg/data",
            "/home/me/.terraform.d/data",
            "/Library/Keychains/a",
            "/Library/Cookies/a",
            "/var/db/a",
            "/var/root/a",
            "/private/var/db/a",
            "/private/var/root/a",
            "C:/Users/me/AppData/Roaming/Microsoft/Credentials/a",
            "C:/Users/me/AppData/Local/Microsoft/Credentials/a",
            "C:/Users/me/AppData/Roaming/gcloud/a",
        ] {
            assert!(!check_readable(path), "必须首读前拒绝 {path:?}");
        }
        for path in [
            "/home/me/Documents/id_rsaxyz.txt",
            "/home/me/.sshx/file",
            "/home/me/.gitignore-stuff/config",
            "/home/me/Documents/notes.txt",
            "C:/Users/me/Documents/report.docx",
            "/home/me/environment.ts",
            "/home/me/.environment",
            "/home/me/credentialsx",
            "/home/me/secret.yamlx",
            "\\\\?\\C:\\项目\\普通.txt",
            "\\\\server\\share\\ordinary.txt",
        ] {
            assert!(check_readable(path), "必须允许合法近似名 {path:?}");
        }
    }
}
