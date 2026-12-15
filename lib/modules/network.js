// Lab: link to the UniFi controller. On phones the Today card opens the UniFi app instead
// (handled by the page, action 'unifi').
function networkGlance(network) {
  const label = network.label || 'unifi controller';
  const words = label.split(' ');
  const last = words.pop();
  const lines = [[words.length ? `${words.join(' ')} ` : '', { strong: last }]];
  if (network.gateway) lines.push(['gateway · ', { strong: network.gateway }]);
  return { status: 'up', lines, foot: 'launch unifi app', action: 'unifi' };
}

module.exports = {
  id: 'network',
  title: 'network',
  area: 'lab',
  enabled: (config) => !!config.network,
  networkGlance,

  setup({ config }) {
    return {
      nav: [{ href: config.network.url, label: 'network', external: true }],
      glance: () => networkGlance(config.network),
    };
  },
};
