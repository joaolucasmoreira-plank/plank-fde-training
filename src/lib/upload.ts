/**
 * The largest file a request's page or the new-request page takes, a
 * recording or a document, in bytes. Vercel refuses a request body over
 * 4.5 MB before the app sees it, so the upload checks this in the browser,
 * and the action again on the server.
 */
export const maxUploadBytes = 4 * 1024 * 1024;

/** What an upload's action answers: nothing, or why the file wasn't taken. */
export type UploadState = { error?: string };

/** The most files the inbox takes in one upload, at most 4 MB in all. */
export const maxInboxFiles = 10;
