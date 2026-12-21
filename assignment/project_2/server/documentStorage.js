import { randomUUID } from "node:crypto";
import { mkdir, open, unlink } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import multer from "multer";

export const documentUploadDirectory = resolve(
  process.env.UPLOAD_DIR || fileURLToPath(new URL("./uploads", import.meta.url)),
);

await mkdir(documentUploadDirectory, { recursive: true });

const allowedTypes = {
  ".pdf": { mimeType: "application/pdf", signature: Buffer.from("%PDF-") },
  ".jpg": { mimeType: "image/jpeg", signature: Buffer.from([0xff, 0xd8, 0xff]) },
  ".jpeg": { mimeType: "image/jpeg", signature: Buffer.from([0xff, 0xd8, 0xff]) },
  ".png": { mimeType: "image/png", signature: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
};

const storage = multer.diskStorage({
  destination: (_req, _file, callback) => callback(null, documentUploadDirectory),
  filename: (_req, file, callback) => callback(null, `${randomUUID()}${extname(file.originalname).toLowerCase()}`),
});

export const uploadDocumentFile = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    const extension = extname(file.originalname).toLowerCase();
    const allowed = allowedTypes[extension];
    if (!allowed || file.mimetype !== allowed.mimeType) {
      callback(new Error("Upload a PDF, JPG, JPEG, or PNG document."));
      return;
    }
    callback(null, true);
  },
}).single("file");

export async function validateDocumentContent(file) {
  const extension = extname(file.originalname).toLowerCase();
  const allowed = allowedTypes[extension];
  const handle = await open(file.path, "r");
  try {
    const signature = Buffer.alloc(allowed.signature.length);
    await handle.read(signature, 0, signature.length, 0);
    return signature.equals(allowed.signature);
  } finally {
    await handle.close();
  }
}

export async function removeStoredDocument(storageName) {
  if (basename(storageName) !== storageName) throw new Error("Invalid stored document name.");
  await unlink(resolve(documentUploadDirectory, storageName));
}
