import multer from "multer";
import fs from "fs";
import path from "path";
import { ApiError } from "../utils/api-error.js";

fs.mkdirSync("./public/temp", { recursive: true });

const ALLOWED_MEDIA_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "video/mp4",
  "video/webm",
  "video/quicktime",
];

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, "./public/temp");
  },
  filename: (_req, file, cb) => {
    const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    cb(null, unique + path.extname(file.originalname || ""));
  },
});

const fileFilter = (_req, file, cb) => {
  if (!ALLOWED_MEDIA_TYPES.includes(file.mimetype)) {
    return cb(new ApiError(400, "Unsupported media file type"));
  }
  cb(null, true);
};

export const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 5 * 1024 * 1024 },
});
