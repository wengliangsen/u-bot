// 可复用测验组件：<div class="quiz" data-src="#quiz-data"></div> + <script type="application/json" id="quiz-data">[{q,options:[...],answer:index,why}]</script>
document.querySelectorAll(".quiz").forEach((root) => {
  const items = JSON.parse(document.querySelector(root.dataset.src).textContent);
  let done = 0, ok = 0;
  const score = document.createElement("p");
  score.className = "score";
  items.forEach((it, i) => {
    const box = document.createElement("div");
    box.className = "q";
    box.innerHTML = `<p>${i + 1}. ${it.q}</p>`;
    const fb = document.createElement("div");
    fb.className = "fb";
    it.options.forEach((text, j) => {
      const b = document.createElement("button");
      b.innerHTML = text;
      b.onclick = () => {
        if (box.dataset.locked) return;
        box.dataset.locked = "1";
        done++;
        const right = j === it.answer;
        if (right) ok++;
        b.classList.add(right ? "right" : "wrong");
        box.querySelectorAll("button")[it.answer].classList.add("right");
        fb.innerHTML = (right ? "✅ 正确。" : "❌ 不对。") + it.why;
        score.textContent = `已答 ${done}/${items.length}，答对 ${ok}`;
      };
      box.appendChild(b);
    });
    box.appendChild(fb);
    root.appendChild(box);
  });
  root.appendChild(score);
});
