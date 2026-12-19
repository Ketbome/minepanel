use super::*;
use crate::servers::{Spec, save};

fn setup(root: &Path) -> Server {
    let s = save(
        root,
        Spec {
            id: "test".into(),
            server_name: "Test".into(),
            edition: Edition::Java,
            server_type: "PAPER".into(),
            minecraft_version: "LATEST".into(),
            port: "25565".into(),
            memory_mb: 1024,
            max_players: 10,
        },
        &Default::default(),
    )
    .unwrap();
    s.ensure_world().unwrap();
    for name in ["world", "world_nether", "Other"] {
        let folder = s.dir.join("mc-data").join(name);
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("level.dat"), name).unwrap();
    }
    s
}

#[test]
fn restore_validates_integrity_and_never_overwrites_worlds() {
    let root = tempfile::tempdir().unwrap();
    let s = setup(root.path());
    let backup = create(&s, "world", 0, 0).unwrap();
    let original = s.dir.join("mc-data/world/level.dat");
    fs::write(&original, b"new").unwrap();
    assert!(matches!(
        restore(&s, &backup.id, "world".into(), true),
        Err(ApiError::FileConflict)
    ));
    restore(&s, &backup.id, "Restored".into(), true).unwrap();
    assert_eq!(current(&s).unwrap(), "Restored");
    assert_eq!(fs::read(original).unwrap(), b"new");
    assert_eq!(
        fs::read(s.dir.join("mc-data/Restored/level.dat")).unwrap(),
        b"world"
    );
    assert_eq!(
        fs::read(s.dir.join("mc-data/Restored_nether/level.dat")).unwrap(),
        b"world_nether"
    );
    assert!(verified(&s, "../server.json").is_err());
    fs::write(directory(&s).unwrap().join(&backup.id), b"corrupt").unwrap();
    assert!(matches!(
        restore(&s, &backup.id, "Corrupt".into(), true),
        Err(ApiError::CorruptBackup)
    ));
    assert_eq!(current(&s).unwrap(), "Restored");
    assert!(!s.dir.join("mc-data/Corrupt").exists());
}

#[test]
fn retention_only_prunes_the_same_task_and_world_after_success() {
    let root = tempfile::tempdir().unwrap();
    let s = setup(root.path());
    let manual = create(&s, "world", 0, 0).unwrap();
    let other = create(&s, "Other", 1, 1).unwrap();
    let task = create(&s, "world", 2, 1).unwrap();
    let old = create(&s, "world", 1, 1).unwrap();
    let latest = create(&s, "world", 1, 1).unwrap();
    assert!(verified(&s, &old.id).is_err());
    fs::remove_file(s.dir.join("mc-data/world/level.dat")).unwrap();
    assert!(create(&s, "world", 1, 1).is_err());
    assert_eq!(catalog(&s).unwrap().len(), 4);
    for item in [manual, other, task, latest] {
        verified(&s, &item.id).unwrap();
    }
}
