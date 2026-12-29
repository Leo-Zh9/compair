import "server-only";

export const apiUrl = () => (process.env.COMPAIR_API_URL ?? "http://localhost:8080").replace(/\/$/, "");

export const maxUploadBytes = () => {
  const n = Number(process.env.COMPAIR_MAX_UPLOAD_BYTES);
  return Number.isFinite(n) && n > 0 ? n : 200 * 1024 * 1024;
};
