// Small touches for the product page: a theme switch that remembers the
// choice, copying the agent command, and on Android phones putting the APK first.
(function () {
  var root = document.documentElement;
  try { var t = localStorage.getItem("site-theme"); if (t) root.dataset.theme = t; } catch (e) {}
  document.getElementById("theme").addEventListener("click", function () {
    var dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    root.dataset.theme = dark ? "light" : "dark";
    try { localStorage.setItem("site-theme", root.dataset.theme); } catch (e) {}
  });
  var copy = document.getElementById("copy");
  copy.addEventListener("click", function () {
    var text = document.getElementById("agent-cmd").textContent;
    (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () {
      copy.textContent = "Copied";
      setTimeout(function () { copy.textContent = "Copy"; }, 2000);
    }, function () { copy.textContent = "Select and copy"; });
  });
  if (/Android/.test(navigator.userAgent)) {
    document.getElementById("hint").textContent = "On this Android device, the app is the version that scans: a web page cannot open network sockets.";
  }
})();
