export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Google Drive file/folder/shared-drive IDs
export const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
