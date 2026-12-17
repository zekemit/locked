import { PresetRows } from '../components/PresetRows.tsx';
import { DetectionPanel } from '../components/DetectionPanel.tsx';

export default function Presets() {
  return (
    <>
      <section className="hub-section" aria-labelledby="p-title">
        <h1 className="hub-h1" id="p-title">Presets</h1>
        <p className="hub-lede hub-measure">Three ready-made block sets. Adding one opens a confirmation inside the extension that lists every site, and nothing is created until you confirm there.</p>
      </section>
      <section className="hub-section hub-two">
        <PresetRows detail />
        <DetectionPanel />
      </section>
    </>
  );
}
