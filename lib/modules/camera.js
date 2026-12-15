// Home: live MJPEG feed from the webcam passed through to this LXC. The viewer is a sheet
// opened from the header (public/camera.js), so there is no page of its own.
const { CameraStream } = require('../camera.js');

function cameraGlance(status) {
  const viewers = status?.viewers ?? 0;
  return {
    status: status?.running ? 'active' : 'idle',
    lines: [
      [{ strong: status?.label || 'camera' }, ' · live feed'],
      status?.lastError && !status.running
        ? [{ dim: `last error: ${status.lastError}` }]
        : viewers ? [{ strong: viewers }, ' watching'] : [{ dim: 'nobody watching' }],
    ],
    foot: 'tap to open',
    action: 'camera',
  };
}

module.exports = {
  id: 'camera',
  title: 'camera',
  area: 'home',
  enabled: (config) => !!config.camera,
  cameraGlance,

  setup({ app, config }) {
    const camera = new CameraStream(config.camera);
    camera.on('error-status', (msg) => console.error(`[camera] ${msg}`));
    // MJPEG stream: render with <img src="/api/camera/stream">. ffmpeg only
    // runs while at least one viewer is connected; nothing is recorded.
    app.get('/api/camera/stream', (req, res) => {
      req.socket.setNoDelay(true);
      camera.addClient(res);
    });
    app.get('/api/camera/status', (_req, res) => res.json(camera.status()));

    return { glance: () => cameraGlance(camera.status()) };
  },
};
