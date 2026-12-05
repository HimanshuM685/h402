export function MerchantMark({ name, address, image, large = false }: { name: string; address: string; image?: string; large?: boolean }) {
  const initials = (name.match(/[a-z0-9]+/gi) ?? ["H"]).slice(0, 2).map(word => word[0]).join("").toUpperCase();
  const tone = [...address].reduce((sum, value) => sum + value.charCodeAt(0), 0) % 3;
  const size = large ? 76 : 38;
  return (
    <span className={large ? "merchant-mark merchant-mark-large" : "merchant-mark"} data-tone={tone} aria-hidden="true">
      {initials}
      {image && <img src={image} width={size} height={size} alt="" referrerPolicy="no-referrer" />}
    </span>
  );
}
