// 24 x 24 stroke icons, drawn with CSS (class "ic").
export const ICONS = {
  menu: "M3 6h18M3 12h18M3 18h18", back: "M15 5l-7 7 7 7", dots: "M12 5h.01M12 12h.01M12 19h.01", close: "M6 6l12 12M18 6L6 18",
  home: "M3 11l9-8 9 8M5 10v10h14V10",
  discovery: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 12h.01",
  topology: "M12 3v6M5 15v-3h14v3M3 15h4v6H3zM10 15h4v6h-4zM17 15h4v6h-4zM9 3h6v6H9z",
  inventory: "M4 4h16v16H4zM4 10h16M10 4v16", diagnostics: "M3 12h4l3-8 4 16 3-8h4",
  remote: "M3 4h18v12H3zM8 20h8M7 9l3 2-3 2M12 13h4", services: "M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01",
  resources: "M4 20V10M10 20V4M16 20v-7M22 20H2", vpn: "M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7z",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z",
  wifi: "M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M2 9a15 15 0 0 1 20 0M12 20h.01", lock: "M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4",
  ethernet: "M3 4h18v12H3zM8 20h8M12 16v4", cellular: "M4 20v-4M9 20v-8M14 20v-12M19 20V4", network: "M12 3v6M6 15v-3h12v3M4 15h4v5H4zM16 15h4v5h-4z",
};
export const svgIcon = (name, label = "") =>
  `<svg class="ic" viewBox="0 0 24 24"${label ? ` role="img" aria-label="${label}"` : ' aria-hidden="true"'}><path d="${ICONS[name] ?? ICONS.network}"/></svg>`;
