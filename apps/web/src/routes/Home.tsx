import { Link } from '../router.tsx';
import { DetectionPanel } from '../components/DetectionPanel.tsx';
import { GateDemo } from '../components/GateDemo.tsx';
import { PresetRows } from '../components/PresetRows.tsx';

export default function Home() {
  return (
    <>
      <section className="hub-hero" aria-labelledby="hero-title">
        <div className="hub-hero__copy">
          <h1 className="hub-display" id="hero-title">Block sites. Write down why you break your own rules.</h1>
          <p className="hub-lede">Locked keeps your focus rules in your browser. When you want past one, it asks you to wait a few seconds and say why. Local-first, no account, nothing leaves your browser.</p>
        </div>
        <div className="hub-hero__side">
          <DetectionPanel />
        </div>
      </section>

      <section className="hub-section" aria-labelledby="gate-title">
        <h2 className="hub-h2" id="gate-title">What the gate feels like</h2>
        <p className="lk-secondary hub-measure">This is the real blocked page with sample data. Wait for the ring to finish, then try the override form.</p>
        <GateDemo />
      </section>

      <section className="hub-section" aria-labelledby="presets-title">
        <h2 className="hub-h2" id="presets-title">Start from a preset</h2>
        <PresetRows detail={false} />
        <p><Link to="/presets" className="hub-more">See every site in each preset</Link></p>
      </section>
    </>
  );
}
