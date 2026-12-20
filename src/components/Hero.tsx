/**
 * Animated picture for the start page: many domains flow into Cloudflare, which fans the change
 * out to DNS, SSL/TLS, DMARC, redirects and Email Sending. Pure SVG + CSS; still when reduced motion is preferred.
 */
const DOMAINS = ["example.com", "shop.net", "brand.io", "mail.org"];
const OUTPUTS: { label: string; d: string }[] = [
  { label: "DNS", d: "M-7 -6h14v12h-14z M-7 -1h14 M-2 -6v12" },
  { label: "SSL", d: "M-6 -1h12v8h-12z M-3.5 -1v-3a3.5 3.5 0 0 1 7 0v3" },
  { label: "DMARC", d: "M-7 -5h14v10h-14z M-7 -4l7 5 7-5" },
  { label: "Redirect", d: "M-7 0h13 M2 -4l4 4-4 4" },
  { label: "Email", d: "M7 -7 -1 1 M7 -7 2 7 -1 1 -7 -2z" },
];

export function Hero() {
  return (
    <svg className="hero" viewBox="0 0 548 260" role="img" aria-label="Many domains flowing into Cloudflare and out to DNS, SSL, DMARC, redirects and Email Sending">
      {/* domains */}
      {DOMAINS.map((name, i) => {
        const y = 40 + i * 60;
        return (
          <g key={name} className="hero-domain" style={{ animationDelay: `${i * 0.35}s` }}>
            <rect x="12" y={y - 16} width="128" height="32" rx="16" className="hero-pill" />
            <circle cx="32" cy={y} r="5" className="hero-dot" />
            <text x="46" y={y + 4} className="hero-text">{name}</text>
            <path d={`M140 ${y} C 190 ${y}, 190 130, 222 130`} className="hero-wire" />
            <circle r="3.5" className="hero-packet" style={{ offsetPath: `path("M140 ${y} C 190 ${y}, 190 130, 222 130")`, animationDelay: `${i * 0.5}s` }} />
          </g>
        );
      })}
      {/* cloud */}
      <g className="hero-cloud">
        <path d="M232 150 a26 26 0 0 1 8-50 a36 36 0 0 1 66-10 a28 28 0 0 1 44 26 a22 22 0 0 1-6 34z" />
        <text x="290" y="137" textAnchor="middle" className="hero-text strong">Cloudflare</text>
      </g>
      {/* outputs */}
      {OUTPUTS.map((o, i) => {
        const y = 26 + i * 52;
        const wire = `M352 130 C 380 130, 380 ${y}, 420 ${y}`;
        return (
          <g key={o.label}>
            <path d={wire} className="hero-wire" />
            <circle r="3.5" className="hero-packet" style={{ offsetPath: `path("${wire}")`, animationDelay: `${1 + i * 0.5}s` }} />
            <g className="hero-out" style={{ animationDelay: `${1.6 + i * 0.5}s` }}>
              <circle cx="440" cy={y} r="20" />
              <path d={o.d} transform={`translate(440 ${y})`} />
              <text x="468" y={y + 4} className="hero-text">{o.label}</text>
            </g>
          </g>
        );
      })}
    </svg>
  );
}
