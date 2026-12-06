CREATE TABLE IF NOT EXISTS users (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  email         VARCHAR(255) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  name          VARCHAR(120) NULL,
  role          ENUM('admin','user') NOT NULL DEFAULT 'user',
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS google_accounts (
  id                INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id           INT UNSIGNED NOT NULL,
  google_id         VARCHAR(64) NOT NULL,
  email             VARCHAR(255) NOT NULL,
  name              VARCHAR(255) NULL,
  picture           VARCHAR(512) NULL,
  refresh_token_enc TEXT NOT NULL,
  scope             TEXT NULL,
  created_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_user_google (user_id, google_id),
  CONSTRAINT fk_ga_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS transfers (
  id                  INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id             INT UNSIGNED NOT NULL,

  source_account_id   INT UNSIGNED NULL,
  source_email        VARCHAR(255) NOT NULL,
  source_folder_id    VARCHAR(128) NOT NULL,
  source_folder_name  VARCHAR(255) NOT NULL,
  source_path         VARCHAR(1024) NOT NULL,
  source_drive_id     VARCHAR(128) NULL,

  dest_account_id     INT UNSIGNED NULL,
  dest_email          VARCHAR(255) NOT NULL,
  dest_folder_id      VARCHAR(128) NOT NULL,
  dest_folder_name    VARCHAR(255) NOT NULL,
  dest_path           VARCHAR(1024) NOT NULL,
  dest_drive_id       VARCHAR(128) NULL,

  options             JSON NOT NULL,
  status              ENUM('queued','running','paused','completed','failed','cancelled') NOT NULL DEFAULT 'queued',

  bytes_done          BIGINT UNSIGNED NOT NULL DEFAULT 0,
  bytes_total         BIGINT UNSIGNED NOT NULL DEFAULT 0,
  files_done          INT UNSIGNED NOT NULL DEFAULT 0,
  files_total         INT UNSIGNED NOT NULL DEFAULT 0,
  speed               DOUBLE NOT NULL DEFAULT 0,
  eta_seconds         INT UNSIGNED NULL,
  errors_count        INT UNSIGNED NOT NULL DEFAULT 0,
  last_error          TEXT NULL,

  started_at          DATETIME NULL,
  finished_at         DATETIME NULL,
  created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  KEY idx_transfers_user (user_id, id),
  KEY idx_transfers_status (status),
  CONSTRAINT fk_tr_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_tr_src  FOREIGN KEY (source_account_id) REFERENCES google_accounts(id) ON DELETE SET NULL,
  CONSTRAINT fk_tr_dst  FOREIGN KEY (dest_account_id)   REFERENCES google_accounts(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS transfer_logs (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  transfer_id INT UNSIGNED NOT NULL,
  level       VARCHAR(16) NOT NULL,
  message     VARCHAR(1000) NOT NULL,
  created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_logs_transfer (transfer_id, id),
  CONSTRAINT fk_log_transfer FOREIGN KEY (transfer_id) REFERENCES transfers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
