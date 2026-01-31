# Serial Monitor Example

A minimal example app demonstrating [react-web-serial](../../README.md) usage with React + Vite.

## Prerequisites

- A Chromium-based browser (Chrome, Edge, Opera)
- A serial device (e.g. Arduino) connected via USB
- HTTPS is required for the Web Serial API. This example uses self-signed certificates (`localhost.pem`, `localhost-key.pem`).

## Setup

```bash
pnpm install
pnpm dev
```

## Arduino sketch

Upload [`echo.ino`](./echo.ino) to your Arduino board. This sketch echoes back any data received over serial.

## What this example does

- Connect / disconnect to a serial port (`baudRate: 9600`)
- Write data to the port
- Subscribe to incoming data and display entries with timestamps
- Clear received data buffer