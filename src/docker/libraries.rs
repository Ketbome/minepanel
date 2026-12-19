use super::*;
use std::fs;

const KEY: &str = "libraries";
const OWNER: &str = "io.minepanel.rust.libraries";

pub(crate) fn enabled(s: &Server) -> bool {
    s.spec.edition == Edition::Java && matches!(s.spec.server_type.as_str(), "FORGE" | "NEOFORGE")
}

fn name(s: &Server) -> String {
    let profile = s.pack.as_ref().map_or("base", |p| p.id.as_str());
    format!("{}-libraries-{profile}", s.name())
}

fn mount_spec() -> Value {
    json!({"type":"volume","source":KEY,"target":"/data/libraries","volume":{"nocopy":true}})
}

pub(super) fn mount(s: &Server, manifest: &mut Value) {
    manifest["volumes"] = json!({(KEY):{"external":true,"name":name(s)}});
    manifest["services"]["mc"]["volumes"]
        .as_array_mut()
        .unwrap()
        .push(mount_spec());
}

// Docker must never resolve a link on the host as a nested mount or seed.
pub(super) fn validate_mount(s: &Server) -> ApiResult<()> {
    let path = s.data_dir().join(KEY);
    if crate::files::metadata(&path)?.is_some() && !crate::servers::real_dir(&path) {
        return Err(ApiError::Protected);
    }
    Ok(())
}

async fn verify(s: &Server) -> ApiResult<()> {
    let volume = name(s);
    let out = cli(
        &["volume", "inspect", "--format", "{{json .}}", &volume],
        None,
        12,
    )
    .await?;
    let info: Value = serde_json::from_str(&out).map_err(|_| ApiError::Operation)?;
    if info["Name"] != volume
        || info["Labels"][OWNER] != s.key
        || info["Driver"] != "local"
        || !(info["Options"].is_null() || info["Options"] == json!({}))
    {
        return Err(ApiError::Unavailable);
    }
    Ok(())
}

// Copy a pre-existing installation once. The source stays on the host and
// subsequent starts keep the volume authoritative, even after a profile switch.
pub(super) async fn prepare(s: &Server, manifest: &Value) -> ApiResult<()> {
    let path = s.data_dir().join(KEY);
    if !path.try_exists()? {
        fs::create_dir(&path)?;
    }
    validate_mount(s)?;
    let volume = name(s);
    cli(
        &[
            "volume",
            "create",
            "--driver",
            "local",
            "--label",
            &format!("{OWNER}={}", s.key),
            &volume,
        ],
        None,
        15,
    )
    .await?;
    verify(s).await?;
    let mc = &manifest["services"]["mc"];
    let data = mc["volumes"][0]["source"]
        .as_str()
        .ok_or(ApiError::Invalid)?;
    let mut cache = mount_spec();
    cache["target"] = json!("/cache");
    let init = json!({
        "volumes":manifest["volumes"],
        "services":{"seed":{
            "image":mc["image"],"network_mode":"none","entrypoint":["/bin/sh","-ec"],
            "volumes":[cache,{"type":"bind","source":format!("{data}/libraries"),"target":"/seed","read_only":true,"bind":{"create_host_path":false}}]
        }}
    });
    let script = "if [ ! -f /cache/.minepanel-ready ]; then
        cp -a /seed/. /cache/
        chown -R 1000:1000 /cache
        touch /cache/.minepanel-ready
    fi";
    project(
        s,
        &init,
        &[
            "run",
            "--rm",
            "--no-deps",
            "-T",
            "--pull",
            "missing",
            "seed",
            script,
        ],
    )
    .await?;
    Ok(())
}

#[cfg(test)]
pub(crate) async fn remove_test_volume(s: &Server) -> ApiResult<()> {
    verify(s).await?;
    cli(&["volume", "rm", &name(s)], None, 20).await?;
    Ok(())
}
