use super::*;
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};
use subtle::ConstantTimeEq;

// Secrets stay outside the web root. Publish only complete files.
fn publish(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(Path::new(".")))?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}

pub async fn local_key(
    path: &Path,
    db: &SqlitePool,
) -> Result<[u8; 32], Box<dyn std::error::Error>> {
    match fs::read(path) {
        Ok(bytes) => Ok(bytes.try_into().map_err(|_| "Arquivo totp.key inválido")?),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            if sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM users WHERE totp_secret IS NOT NULL OR totp_pending IS NOT NULL)")
                .fetch_one(db).await? {
                return Err("Restaure totp.key junto com o banco de dados.".into());
            }
            let mut key = [0; 32];
            OsRng.fill_bytes(&mut key);
            publish(path, &key)?;
            Ok(key)
        }
        Err(e) => Err(e.into()),
    }
}

fn random_code() -> String {
    let mut bytes = [0; 16];
    OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

#[cfg(test)]
pub static TEST_CODE: std::sync::LazyLock<String> = std::sync::LazyLock::new(random_code);

pub struct Setup {
    path: PathBuf,
    issued: Mutex<Option<(Instant, [u8; 32])>>,
}

impl Setup {
    pub async fn new(path: PathBuf, db: &SqlitePool) -> ApiResult<Self> {
        let setup = Self {
            path,
            issued: Mutex::new(None),
        };
        if empty(db).await? {
            setup.issue(true)?;
            eprintln!(
                "Código de instalação disponível em {}",
                setup.path.display()
            );
        }
        Ok(setup)
    }

    pub fn issue(&self, initial: bool) -> ApiResult<()> {
        let mut issued = self.issued.lock().map_err(|_| ApiError::Internal)?;
        if !initial && issued.is_none() {
            return Ok(());
        }
        if issued
            .as_ref()
            .is_some_and(|(time, _)| time.elapsed() < Duration::from_secs(900))
        {
            return Ok(());
        }
        #[cfg(not(test))]
        let code = random_code();
        #[cfg(test)]
        let code = TEST_CODE.clone();
        publish(&self.path, code.as_bytes())?;
        *issued = Some((Instant::now(), Sha256::digest(code).into()));
        Ok(())
    }

    pub fn verify(&self, code: &str) -> ApiResult<()> {
        let issued = self.issued.lock().map_err(|_| ApiError::Internal)?;
        let candidate: [u8; 32] = Sha256::digest(code.trim()).into();
        if issued.as_ref().is_some_and(|(time, hash)| {
            time.elapsed() < Duration::from_secs(900) && bool::from(hash.ct_eq(&candidate))
        }) {
            Ok(())
        } else {
            Err(ApiError::SetupCode)
        }
    }

    pub fn finish(&self) {
        if let Ok(mut issued) = self.issued.lock() {
            *issued = None;
            if let Err(error) = fs::remove_file(&self.path) {
                eprintln!("Código invalidado, mas não foi possível remover o arquivo: {error}");
            }
        }
    }
}
