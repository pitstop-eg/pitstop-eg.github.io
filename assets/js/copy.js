// Copy a social handle when its button is clicked; icon flips to a check briefly.
const copyStatus = document.querySelector("[data-copy-status]");

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
}

document.querySelectorAll("[data-copy]").forEach((button) => {
  let timer;
  button.addEventListener("click", async () => {
    await copyText(button.dataset.copy);
    button.classList.add("copied");
    if (copyStatus) copyStatus.textContent = `${button.dataset.copiedLabel} ${button.dataset.copy}`;
    clearTimeout(timer);
    timer = setTimeout(() => button.classList.remove("copied"), 1500);
  });
});
