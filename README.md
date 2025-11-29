# Pi Camera Stream

A Raspberry Pi camera streaming server built with Node.js and TypeScript. Provides live MJPEG video streaming and high-resolution photo capture through a web interface.

## Requirements

- Raspberry Pi with camera module
- Node.js 18+
- `rpicam-vid` and `rpicam-still` (included in Raspberry Pi OS)

## Installation

```bash
git clone <repository-url>
cd camera-stream
npm install
```

## Usage

### Development
```bash
npm run dev
```

### Production
```bash
npm run build
npm start
```

The server runs on port 8000. Open `http://<pi-ip>:8000` in a browser.

## Note

This project was built with AI assistance.

## License

MIT
