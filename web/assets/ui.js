/* Reduced motion: from the system setting, or ?reduced=1 in the address for checks. */
window.DS = { reduced: () => matchMedia("(prefers-reduced-motion: reduce)").matches || /[?&]reduced=1/.test(location.search) };
