// Where the plugin fetches /api/g2/brief and /api/g2/pages from. Empty means "the server that
// served this page", which is the case for dev-mode sideloading. The .ehpk
// build (tools/g2-plugin/build.sh) overwrites this with the dashboard's URL.
export const API_BASE = '';
