/**
 * The largest recording the request page takes, in bytes. Vercel refuses a
 * request body over 4.5 MB before the app sees it, so the upload checks this
 * in the browser, and the action again on the server.
 */
export const maxRecordingBytes = 4 * 1024 * 1024;
