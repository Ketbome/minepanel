use super::*;
use crate::servers::{Spec, save};
use zip::{ZipWriter, write::SimpleFileOptions};

fn sample(path: &Path, edition: Edition, kind: &str) -> Server {
    let server = save(
        path,
        Spec {
            id: "example".into(),
            server_name: "Test".into(),
            edition,
            server_type: kind.into(),
            minecraft_version: "LATEST".into(),
            port: "25565".into(),
            memory_mb: 1024,
            max_players: 10,
        },
        &Default::default(),
    )
    .unwrap();
    server.ensure_world().unwrap();
    server
}

fn build_zip(names: &[&str]) -> File {
    let mut zip = ZipWriter::new(tempfile::tempfile().unwrap());
    for name in names {
        zip.start_file(*name, SimpleFileOptions::default()).unwrap();
        zip.write_all(b"fixture").unwrap();
    }
    zip.finish().unwrap()
}

#[test]
fn round_trip_preserves_paper_dimensions_and_selected_world() {
    let dir = tempfile::tempdir().unwrap();
    let s = sample(dir.path(), Edition::Java, "PAPER");
    let base = root(&s).unwrap();
    for part in ["world", "world_nether", "world_the_end"] {
        fs::create_dir(base.join(part)).unwrap();
        fs::write(base.join(part).join("level.dat"), part).unwrap();
    }
    assert_eq!(inventory(&s).unwrap().0["worlds"], json!(["world"]));
    let zip = package::pack(&s, "world").unwrap();
    package::unpack(&s, "Copia", zip).unwrap();
    for suffix in ["", "_nether", "_the_end"] {
        assert_eq!(
            fs::read_to_string(base.join(format!("Copia{suffix}/level.dat"))).unwrap(),
            format!("world{suffix}")
        );
    }
    let active = change_level(
        &s,
        Change::Select {
            name: "Copia".into(),
        },
    )
    .unwrap();
    assert_eq!(active.0["active"], "Copia");
    assert_eq!(selected(&s).unwrap().unwrap(), "Copia");
    let archive = |name: &str| {
        change_level(
            &s,
            Change::Archive {
                name: name.into(),
                confirm: name.into(),
            },
        )
    };
    assert!(matches!(archive("Copia"), Err(ApiError::Protected)));
    assert!(archive("world").is_ok());
    assert!(!base.join("world_the_end").exists());
    assert!(base.join("Copia_the_end/level.dat").is_file());
}

#[test]
fn bedrock_import_accepts_wrapped_world_and_rejects_overwrite() {
    let dir = tempfile::tempdir().unwrap();
    let s = sample(dir.path(), Edition::Bedrock, "VANILLA");
    let zip = build_zip(&["Save/level.dat", "Save/db/CURRENT"]);
    package::unpack(&s, "Praia", zip).unwrap();
    let base = root(&s).unwrap();
    assert_eq!(fs::read(base.join("Praia/db/CURRENT")).unwrap(), b"fixture");
    let zip = package::pack(&s, "Praia").unwrap();
    package::unpack(&s, "Outro", zip).unwrap();
    assert!(matches!(
        package::unpack(&s, "Praia", build_zip(&["level.dat"])),
        Err(ApiError::FileConflict)
    ));
    assert!(package::unpack(&s, "Java", build_zip(&["level.dat", "region/a.mca"])).is_err());
    assert!(!base.join("Java").exists());
}

#[test]
fn unsafe_or_ambiguous_imports_never_publish_a_world() {
    let dir = tempfile::tempdir().unwrap();
    let s = sample(dir.path(), Edition::Java, "VANILLA");
    for names in [
        &["level.dat", "../../injected"][..],
        &["level.dat", "sub\\..\\bad"],
        &["level.dat", "hello:ads"],
        &["a/level.dat", "b/level.dat"],
        &["level.dat", "db/CURRENT"],
        &["region/no-level"],
    ] {
        assert!(
            package::unpack(&s, "Test", build_zip(names)).is_err(),
            "{names:?}"
        );
        assert!(!root(&s).unwrap().join("Test").exists());
        assert!(!s.dir.join("injected").exists());
    }
    for name in [
        "",
        "CON",
        "../escape",
        "plugins",
        "world_nether",
        "bad\nvalue",
        "$USER",
    ] {
        assert!(!valid_level(name));
    }
}
