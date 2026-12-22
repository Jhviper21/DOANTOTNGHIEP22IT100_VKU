export function pwaInstallGuidance(secureContext: boolean, canInstall: boolean): string {
  if (!secureContext) {
    return "To install HealthGuard AI as a PWA on your phone, open the HTTPS version. HTTP over a LAN IP is for viewing the interface only.";
  }
  if (canInstall) return "Your browser supports app installation or instructions for adding it to the Home Screen.";
  return "If the install button does not appear, use the browser menu: Install app in Chrome, or Share → Add to Home Screen in Safari.";
}
