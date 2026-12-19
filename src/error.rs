use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::json;

pub type ApiResult<T> = Result<T, ApiError>;
#[derive(Debug)]
pub enum ApiError {
    MissingDependency,
    DependencyConflict,
    Modrinth,
    InvalidPack,
    Integrity,
    ActivePack,
    PinVersion,
    InvalidExtension,
    Unsupported,
    PendingVersion,
    CorruptBackup,
    ResumeFailed,
    TaskMissing,
    FileMissing,
    FileConflict,
    FileLimit,
    InvalidWorld,
    Protected,
    StopRequired,
    ServerConflict,
    ServerNotFound,
    Busy,
    Docker,
    Operation,
    Unavailable,
    Eula,
    Timeout,
    Port,
    Unauthorized,
    SetupCode,
    SecondFactor,
    Verification,
    Forbidden,
    Conflict,
    Invalid,
    NotFound,
    Internal,
    Limited,
}

impl ApiError {
    pub fn details(&self) -> (StatusCode, &'static str) {
        use StatusCode as S;
        match self {
            Self::MissingDependency => (
                S::BAD_REQUEST,
                "Dependência obrigatória sem versão compatível para este servidor. Confira o projeto no Modrinth.",
            ),
            Self::DependencyConflict => (
                S::CONFLICT,
                "Há versões conflitantes, arquivos alterados ou mods desabilitados. Confira Plugins e mods antes de tentar novamente.",
            ),
            Self::Modrinth => (
                S::BAD_GATEWAY,
                "Não foi possível consultar o Modrinth ou baixar o arquivo. Tente novamente.",
            ),
            Self::InvalidPack => (
                S::BAD_REQUEST,
                "Modpack inválido ou incompatível. Use .mrpack para Fabric, Forge ou NeoForge com arquivos de servidor.",
            ),
            Self::Integrity => (
                S::BAD_REQUEST,
                "O arquivo não confere com o tamanho ou hash esperado.",
            ),
            Self::ActivePack => (
                S::CONFLICT,
                "Desative o modpack antes de alterar a versão ou arquivar o pacote ativo.",
            ),
            Self::PinVersion => (
                S::BAD_REQUEST,
                "Defina uma versão numérica de Minecraft em Versão antes de instalar pelo catálogo.",
            ),
            Self::InvalidExtension => (
                S::BAD_REQUEST,
                "JAR inválido ou incompatível com o tipo do servidor. Confira os arquivos ativos.",
            ),
            Self::Unsupported => (
                S::BAD_REQUEST,
                "Ação incompatível com a edição ou o tipo do servidor.",
            ),
            Self::PendingVersion => (
                S::CONFLICT,
                "A configuração do servidor mudou. Atualize o painel.",
            ),
            Self::CorruptBackup => (
                S::CONFLICT,
                "A verificação de integridade do backup falhou.",
            ),
            Self::ResumeFailed => (
                S::BAD_GATEWAY,
                "Não foi possível confirmar o retorno do servidor após a parada. Verifique o Docker e os backups.",
            ),
            Self::TaskMissing => (S::NOT_FOUND, "Tarefa não encontrada."),
            Self::FileMissing => (S::NOT_FOUND, "Arquivo ou pasta não encontrado."),
            Self::FileConflict => (
                S::CONFLICT,
                "O destino já existe ou o arquivo mudou. Atualize a lista.",
            ),
            Self::FileLimit => (
                S::PAYLOAD_TOO_LARGE,
                "O conteúdo excede o limite de tamanho ou de arquivos.",
            ),
            Self::InvalidWorld => (
                S::BAD_REQUEST,
                "Confira o nome e a estrutura do mundo. O pacote deve conter um único mundo com level.dat.",
            ),
            Self::Protected => (
                S::FORBIDDEN,
                "Caminho protegido. Gerencie mundos na aba Mundos.",
            ),
            Self::StopRequired => (S::CONFLICT, "Pare o servidor antes desta operação."),
            Self::ServerConflict => (
                S::CONFLICT,
                "Identificador ou intervalo de portas já reservado.",
            ),
            Self::ServerNotFound => (S::NOT_FOUND, "Servidor não encontrado."),
            Self::Busy => (S::CONFLICT, "Uma operação já está em andamento."),
            Self::Docker => (
                S::SERVICE_UNAVAILABLE,
                "Docker indisponível. Abra o Docker Desktop no modo Linux e tente novamente.",
            ),
            Self::Operation => (
                S::BAD_GATEWAY,
                "Falha no Docker. Confira a imagem, a conexão e os registros do contêiner.",
            ),
            Self::Port => (
                S::CONFLICT,
                "O Docker não conseguiu reservar a porta no computador.",
            ),
            Self::Unavailable => (
                S::CONFLICT,
                "O contêiner não está disponível para esta operação.",
            ),
            Self::Eula => (
                S::PRECONDITION_REQUIRED,
                "Aceite a EULA do Minecraft antes da primeira inicialização.",
            ),
            Self::Timeout => (
                S::GATEWAY_TIMEOUT,
                "O Docker demorou para responder. Confira o estado antes de repetir.",
            ),
            Self::Unauthorized => (S::UNAUTHORIZED, "Credenciais inválidas ou sessão expirada."),
            Self::SetupCode => (
                S::FORBIDDEN,
                "Código de instalação incorreto ou expirado. Recarregue a página e consulte data/setup-code.txt.",
            ),
            Self::SecondFactor => (
                S::PRECONDITION_REQUIRED,
                "Informe o código do autenticador ou o código de recuperação.",
            ),
            Self::Verification => (
                S::FORBIDDEN,
                "Senha ou código inválido, expirado ou já utilizado.",
            ),
            Self::Forbidden => (S::FORBIDDEN, "Acesso negado."),
            Self::Conflict => (
                S::CONFLICT,
                "Conta já cadastrada ou configuração já concluída.",
            ),
            Self::Invalid => (S::BAD_REQUEST, "Confira os dados informados."),
            Self::NotFound => (S::NOT_FOUND, "Usuário não encontrado."),
            Self::Internal => (S::INTERNAL_SERVER_ERROR, "Erro interno."),
            Self::Limited => (
                S::TOO_MANY_REQUESTS,
                "Muitas tentativas. Aguarde um minuto.",
            ),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, message) = self.details();
        (
            status,
            Json(json!({"statusCode":status.as_u16(),"message":message})),
        )
            .into_response()
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(err: sqlx::Error) -> Self {
        if err
            .as_database_error()
            .is_some_and(|e| e.is_unique_violation())
        {
            return Self::Conflict;
        }
        eprintln!("Erro de banco de dados: {err}");
        Self::Internal
    }
}

impl From<std::io::Error> for ApiError {
    fn from(err: std::io::Error) -> Self {
        match err.kind() {
            std::io::ErrorKind::NotFound => Self::FileMissing,
            std::io::ErrorKind::AlreadyExists => Self::FileConflict,
            _ => {
                eprintln!("Erro de arquivo: {err}");
                Self::Internal
            }
        }
    }
}
