// Every area of the dashboard, in navigation order within each area (see lib/registry.js).
// To add an area: write lib/modules/<name>.js and list it here.
module.exports = [
  // me
  require('./oura.js'),
  require('./fitness.js'),
  require('./calendar.js'),
  require('./tasks.js'),
  // home
  require('./weather.js'),
  require('./lights.js'),
  require('./tv.js'),
  require('./camera.js'),
  require('./chat.js'),
  // learn
  require('./espanol.js'),
  // lab
  require('./monitoring.js'),
  require('./minecraft.js'),
  require('./network.js'),
];
