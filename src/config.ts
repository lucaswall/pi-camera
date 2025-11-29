import path from 'path';

export const PORT = 8000;
export const MAX_FRAME_BUFFER_SIZE = 10 * 1024 * 1024;
export const CAMERA_STARTUP_TIMEOUT = 5000;
export const CAPTURE_TIMEOUT = 15000;

export const JPEG_START = Buffer.from([0xFF, 0xD8]);
export const JPEG_END = Buffer.from([0xFF, 0xD9]);
export const MJPEG_BOUNDARY = Buffer.from('--FRAME\r\nContent-Type: image/jpeg\r\n\r\n');

export const CAPTURES_DIR = path.join(__dirname, '..', 'captures');

