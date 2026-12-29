export default function Logo() {
  return (
    <div className="brand" aria-label="Nepholio home" style={{ color: '#285b49' }}>
      <img src="/brand/nepholio-mark.png" alt="" width="32" height="34"
        style={{ flexShrink: 0, mixBlendMode: 'multiply' }} />
      <span>Nepholio</span>
    </div>
  );
}
