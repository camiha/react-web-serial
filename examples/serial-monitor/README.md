# Serial Monitor Example

A minimal example app demonstrating [react-web-serial](../../README.md) usage with React + Vite.

The example imports `react-web-serial` like any consumer would, but Vite and TypeScript are configured to resolve it to this repository's `src/` so it always runs the current working tree without a build or publish step.

## Prerequisites

- A Chromium-based browser (Chrome, Edge, Opera)
- A serial device (e.g. Arduino) connected via USB
- Web Serial needs a secure context. `http://localhost` qualifies, so the dev server works out of the box. To serve over HTTPS instead, generate certificates once (for example with [mkcert](https://github.com/FiloSottile/mkcert)) and the dev server picks them up:

```bash
mkcert -install
mkcert localhost
```

## Setup

```bash
pnpm install   # in the repository root, for the library's dependencies
cd examples/serial-monitor
pnpm install
pnpm dev
```

## Arduino sketch

Upload [`echo.ino`](./echo.ino) to your Arduino board. This sketch echoes back any data received over serial.

## What this example does

- Choose a baud rate and connect through the port chooser
- Reconnect to an already permitted port without the chooser (`getPorts()` + `connect({ port })`)
- Show the connection `status`, dismissable errors and whether a read loop is running
- Write data to the port
- Start / stop reading and display entries with timestamps (binary as hex)
- Clear the received data buffer
