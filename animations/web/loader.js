// Loads an animation's bundle (/anim/<name>.js) when its figure comes near
// the viewport, and mounts it. Until then, and without JavaScript, the
// figure shows its still image.
const figures = document.querySelectorAll("figure[data-anim]");
const io = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    io.unobserve(e.target);
    const name = e.target.dataset.anim;
    import(`/anim/${name}.js`).then((m) => m.mount(e.target)).catch((err) => console.error(`animation ${name}:`, err));
  }
}, { rootMargin: "600px 0px" });
figures.forEach((f) => io.observe(f));
