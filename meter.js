const API = "https://sultan-api.laila-dawry.workers.dev";
const f = n => Number(n || 0).toLocaleString("ar-EG");
const kb = n => {
  const v = Number(n || 0);
  if (v >= 1073741824) return (v / 1073741824).toFixed(2) + " جيجا";
  if (v >= 1048576) return (v / 1048576).toFixed(1) + " ميجا";
  if (v >= 1024) return (v / 1024).toFixed(0) + " كيلو";
  return f(v) + " بايت";
};
const $ = id => document.getElementById(id);

function paint(d) {
  $("month").textContent = "شهر " + (d.month || "—") + " · بيتحدث لوحده كل دقيقة";
  $("visits").textContent = f(d.visits);
  $("pct").textContent = (d.pct || 0) + "٪";
  $("rem").textContent = f(d.remaining);
  $("cap").textContent = f(d.cap);
  $("sb").textContent = f((d.supabase_reads || 0) + (d.image_reads || 0));
  $("bytes").textContent = kb(d.bytes_from_supabase);
  $("saved").textContent = kb(d.bytes_saved_estimate);
  const p = Math.max(0, Math.min(100, Number(d.pct) || 0));
  $("bar").style.width = p + "%";
  for (const th of [70, 85, 95]) {
    const el = $("c" + th);
    el.classList.toggle("on", p >= th);
    el.textContent = (th === 70 ? "٧٠٪" : th === 85 ? "٨٥٪" : "٩٥٪") + (p >= th ? " ✓" : "");
  }
  $("upd").textContent = "آخر تحديث: " + new Date().toLocaleTimeString("ar-EG", { hour: "2-digit", minute: "2-digit" });
}

async function tick() {
  try {
    const r = await fetch(API + "/usage", { cache: "no-store" });
    if (!r.ok) throw new Error(r.status);
    paint(await r.json());
  } catch (e) {
    $("upd").innerHTML = '<span class="err">مش قادر أقرا الأرقام دلوقتي — هجرّب تاني بعد شوية</span>';
  }
}
tick();
setInterval(tick, 60000);
