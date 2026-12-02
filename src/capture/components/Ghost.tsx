import { ShotCopy } from '../copy';

/** Schematic coaching drawing (never a real photo). Shows where the roof should sit in the frame. SAMPLE-marked. */
export function Ghost({ shot, caption }: { shot: ShotCopy; caption: string }) {
  const square = shot.overlay === 'square';
  return (
    <figure className="cap-ghost">
      <svg viewBox="0 0 320 176" role="img" aria-label={`Sample drawing, ${shot.example}. ${caption}`} focusable="false">
        <rect x="0" y="0" width="320" height="176" fill="#eef3fb" />
        <rect x="0" y="0" width="320" height="40" fill="#dce8fa" />
        <text x="10" y="26" className="cap-ghost__sky">sky above the ridge</text>
        {square ? (
          <g>
            <polygon points="48,104 272,104 222,56 98,56" fill="#fff" stroke="#0a1628" strokeWidth="3" />
            <line x1="98" y1="56" x2="222" y2="56" stroke="#1b5de0" strokeWidth="3" strokeDasharray="8 6" />
            <rect x="70" y="104" width="180" height="46" fill="#fff" stroke="#0a1628" strokeWidth="3" />
            <rect x="148" y="116" width="24" height="34" fill="#dce8fa" stroke="#0a1628" strokeWidth="2" />
          </g>
        ) : (
          <g>
            <polygon points="46,98 160,112 276,92 210,56 118,60" fill="#fff" stroke="#0a1628" strokeWidth="3" />
            <polygon points="62,106 160,120 160,154 62,140" fill="#fff" stroke="#0a1628" strokeWidth="3" />
            <polygon points="160,120 262,100 262,134 160,154" fill="#fff" stroke="#0a1628" strokeWidth="3" />
            <line x1="160" y1="44" x2="160" y2="160" stroke="#1b5de0" strokeWidth="3" strokeDasharray="8 6" />
          </g>
        )}
        <line x1="46" y1="166" x2="274" y2="166" stroke="#1b5de0" strokeWidth="3" />
        <line x1="46" y1="160" x2="46" y2="172" stroke="#1b5de0" strokeWidth="3" />
        <line x1="274" y1="160" x2="274" y2="172" stroke="#1b5de0" strokeWidth="3" />
        <text x="160" y="160" textAnchor="middle" className="cap-ghost__brk">60–80% of the width</text>
        <rect x="236" y="6" width="78" height="22" rx="4" fill="#0a1628" />
        <text x="275" y="22" textAnchor="middle" className="cap-ghost__badge">SAMPLE</text>
      </svg>
      <figcaption className="cap-sr">{caption}</figcaption>
    </figure>
  );
}
