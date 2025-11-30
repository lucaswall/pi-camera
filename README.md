# Pi Camera Stream

A Raspberry Pi camera streaming server built with Node.js and TypeScript. Provides live MJPEG video streaming, high-resolution photo capture, and face recognition through a web interface.

## Requirements

- Raspberry Pi with camera module
- Node.js 22+ (tested on 22 and 24)
- `rpicam-vid` and `rpicam-still` (included in Raspberry Pi OS)

## Installation

```bash
git clone <repository-url>
cd camera-stream
npm install
```

### Raspberry Pi ARM64 Note

On Raspberry Pi (ARM64), the prebuilt `canvas` binaries have a page alignment issue. You must rebuild from source:

```bash
# Install build dependencies (one-time)
sudo apt-get install -y build-essential libcairo2-dev libpango1.0-dev libjpeg-dev libgif-dev librsvg2-dev libpixman-1-dev

# Rebuild canvas
npm rebuild canvas --build-from-source
```

### Face Recognition Models

Download the face-api.js models (required for face recognition):

```bash
mkdir -p models && cd models
curl -sLO https://raw.githubusercontent.com/vladmandic/face-api/master/model/ssd_mobilenetv1_model-weights_manifest.json
curl -sLO https://raw.githubusercontent.com/vladmandic/face-api/master/model/ssd_mobilenetv1_model.bin
curl -sLO https://raw.githubusercontent.com/vladmandic/face-api/master/model/face_landmark_68_model-weights_manifest.json
curl -sLO https://raw.githubusercontent.com/vladmandic/face-api/master/model/face_landmark_68_model.bin
curl -sLO https://raw.githubusercontent.com/vladmandic/face-api/master/model/face_recognition_model-weights_manifest.json
curl -sLO https://raw.githubusercontent.com/vladmandic/face-api/master/model/face_recognition_model.bin
cd ..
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
