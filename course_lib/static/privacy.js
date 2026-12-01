// The privacy policy page: loads its text from privacy-content.html so the words can be
// updated without touching this shell. No analytics, no tracking, just a fetch.
(function () {
  var loading = document.getElementById("privacy-loading");
  var content = document.getElementById("privacy-content");
  if (!loading || !content) return;
  fetch("privacy-content.html").then(function (response) {
    if (!response.ok) throw new Error("policy text unavailable");
    return response.text();
  }).then(function (html) {
    content.innerHTML = html;
    content.hidden = false;
    loading.hidden = true;
  }).catch(function () {
    loading.textContent = "The privacy policy couldn't be loaded. Reload the page to try again.";
  });
})();
