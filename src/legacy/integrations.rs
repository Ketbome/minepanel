use super::*;
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305,
    aead::{Aead, Payload},
};
use rand_core::{OsRng, RngCore};
use sqlx::{Column, TypeInfo, ValueRef, sqlite::SqliteRow};
use std::io::Write;

// Preserve even provider-specific columns, without exposing webhook URLs or keys in the API.
fn record(row: &SqliteRow) -> Result<Vec<u8>> {
    let mut data = serde_json::Map::new();
    for col in row.columns() {
        let i = col.ordinal();
        let raw = row.try_get_raw(i)?;
        let v = if raw.is_null() {
            Value::Null
        } else {
            match raw.type_info().name() {
                "INTEGER" | "BOOLEAN" | "INT4" => Value::from(row.try_get_unchecked::<i64, _>(i)?),
                "REAL" => Value::from(row.try_get_unchecked::<f64, _>(i)?),
                "TEXT" | "DATETIME" | "DATE" | "TIME" => {
                    Value::from(row.try_get_unchecked::<String, _>(i)?)
                }
                _ => {
                    return Err(
                        "Coluna de integração incompatível. Preserve a cópia original.".into(),
                    );
                }
            }
        };
        data.insert(col.name().into(), v);
    }
    Ok(serde_json::to_vec(&data)?)
}

pub(super) async fn import(
    old: &mut SqliteConnection,
    new: &mut SqliteConnection,
    out: &Path,
) -> Result<()> {
    let mut key = [0u8; 32];
    OsRng.fill_bytes(&mut key);
    let cipher = XChaCha20Poly1305::new((&key).into());
    let mut total = 0;
    for (name, query) in [
        ("settings", "SELECT * FROM settings"),
        ("instance_settings", "SELECT * FROM instance_settings"),
        ("alert_configs", "SELECT * FROM alert_configs"),
        ("api_tokens", "SELECT * FROM api_tokens"),
    ] {
        if !table(old, name).await? {
            continue;
        }
        let rows = sqlx::query(query).fetch_all(&mut *old).await?;
        for row in &rows {
            if name == "instance_settings"
                && row.columns().iter().any(|c| c.name() == "proxy_enabled")
                && row.try_get::<Option<bool>, _>("proxy_enabled")? == Some(true)
            {
                return Err(
                    "Proxy de Minecraft ativo na configuração da instância. Revise as rotas."
                        .into(),
                );
            }
            let id: i64 = row.try_get("id")?;
            let user: Option<i64> = match name {
                "settings" | "api_tokens" => Some(row.try_get("user_id")?),
                _ => None,
            };
            let plain = record(row)?;
            let aad = format!("{name}/{id}/{user:?}");
            let mut nonce = [0u8; 24];
            OsRng.fill_bytes(&mut nonce);
            let encrypted = cipher
                .encrypt(
                    (&nonce).into(),
                    Payload {
                        msg: &plain,
                        aad: aad.as_bytes(),
                    },
                )
                .map_err(|_| "Falha ao proteger integração")?;
            let mut bytes = nonce.to_vec();
            bytes.extend(encrypted);
            sqlx::query(
                "INSERT INTO integration_records(source,source_id,owner_id,sealed) VALUES(?,?,?,?)",
            )
            .bind(name)
            .bind(id)
            .bind(user)
            .bind(bytes)
            .execute(&mut *new)
            .await?;
        }
        total += rows.len();
        eprintln!("{name}: {} registros importados, inativos.", rows.len());
    }
    if total > 0 {
        let mut file = tempfile::NamedTempFile::new_in(out)?;
        file.write_all(&key)?;
        file.as_file().sync_all()?;
        file.persist_noclobber(out.join("integrations.key"))?;
    }
    Ok(())
}

pub(crate) async fn verify(db: &sqlx::SqlitePool, dir: &Path) -> Result<()> {
    let rows = sqlx::query("SELECT source,source_id,owner_id,sealed FROM integration_records")
        .fetch_all(db)
        .await?;
    if rows.is_empty() {
        return Ok(());
    }
    let key = fs::read(dir.join("integrations.key"))
        .map_err(|_| "Restaure integrations.key junto com o banco.")?;
    let cipher =
        XChaCha20Poly1305::new_from_slice(&key).map_err(|_| "Chave de integração incorreta")?;
    for row in rows {
        let source: &str = row.try_get("source")?;
        let id: i64 = row.try_get("source_id")?;
        let owner: Option<i64> = row.try_get("owner_id")?;
        let aad = format!("{source}/{id}/{owner:?}");
        let sealed: &[u8] = row.try_get("sealed")?;
        let (nonce, data) = sealed
            .split_first_chunk::<24>()
            .ok_or("Registro de integração incompleto")?;
        let plain = cipher
            .decrypt(
                nonce.into(),
                Payload {
                    msg: data,
                    aad: aad.as_bytes(),
                },
            )
            .map_err(|_| "Confira a integridade das integrações e a chave do backup.")?;
        let json: Value = serde_json::from_slice(&plain)?;
        if json["id"].as_i64() != Some(id) || json["user_id"].as_i64() != owner {
            return Err("Integração com identificação inconsistente".into());
        }
    }
    Ok(())
}
