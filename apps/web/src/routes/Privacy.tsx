export default function Privacy() {
  return (
    <section className="hub-section hub-prose" aria-labelledby="priv-title">
      <h1 className="hub-h1" id="priv-title">Privacy</h1>
      <p className="hub-lede">Locked has no server and no account. Here is what that means in practice.</p>

      <h2 className="hub-h2">What stays in your browser</h2>
      <p>Your block sets, rules, override history and daily counts are saved in Chrome’s extension storage on this device. If you use Chrome sync, a one-way copy of your sites and sets is also written to your Chrome profile, so Google holds it as part of that profile. Locked can’t read it from anywhere else.</p>

      <h2 className="hub-h2">What this website can see</h2>
      <p>This site is static files. It has no database, no analytics and no cookies. When you open the Insights page, the page asks your own extension for counts, and the answer stays in your browser tab. Site names are included only if you turn on “Share top domains” in the extension’s settings, and it is off by default.</p>

      <h2 className="hub-h2">What the extension can do on this page</h2>
      <p>The page can ask the extension four things: whether it is installed, a summary of counts, to open its dashboard, and to propose one of three bundled presets. A proposal does nothing until you press Confirm inside the extension. This page cannot add, remove or relax a rule.</p>

      <h2 className="hub-h2">Why Locked asks for broad site access</h2>
      <p>Chrome only lets an extension redirect a blocked page when it has access to the sites it blocks. Locked uses that access to match the address you typed against your own rules. It does not read page contents and it makes no network requests of its own.</p>

      <h2 className="hub-h2">Private windows</h2>
      <p>If you allow Locked in Incognito, blocked sites stay blocked there, but Chrome shows its own error page instead of the gate, and nothing is counted or journalled for those visits.</p>

      <h2 className="hub-h2">Delete everything</h2>
      <p>Open the dashboard, go to Settings, and choose Delete all data. Removing the extension also removes its storage.</p>
    </section>
  );
}
