// Runs only in the YouTube Music page, before its player scripts.
(() => {
  if (location.hostname !== "music.youtube.com" || window.top !== window) return;

  /** Names added by Brave's filter list since this version came out; adblock.rs fills them in. */
  const LISTED_FIELDS = [];
  const AD_FIELDS = new Set(["adPlacements", "playerAds", "adSlots", ...LISTED_FIELDS]);

  // Player responses can contain ads inline rather than in separate requests.
  const removePlayerAds = (result) => {
    if (!result || typeof result !== "object") return result;
    if (Array.isArray(result)) {
      // Several responses in one: [{ playerResponse }, { response }].
      for (const part of result) if (!Array.isArray(part)) removePlayerAds(part);
      return result;
    }
    const player = result.playerResponse && typeof result.playerResponse === "object"
      ? result.playerResponse
      : result;
    if (!("videoDetails" in player) && !("playabilityStatus" in player)) return result;
    try {
      for (const name of AD_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(player, name)) delete player[name];
      }
    } catch {
      // A page-provided reviver can return a frozen or proxy object.
    }
    return result;
  };

  // A page can also carry its first song's response as a plain object in its HTML.
  let initialResponse;
  Object.defineProperty(window, "ytInitialPlayerResponse", {
    configurable: true,
    enumerable: true,
    get: () => initialResponse,
    set: (value) => {
      initialResponse = removePlayerAds(value);
    },
  });

  const parse = JSON.parse;
  JSON.parse = function (...args) {
    return removePlayerAds(Reflect.apply(parse, this, args));
  };

  // Response.json() parses natively and does not call the page's JSON.parse.
  if (typeof Response !== "undefined" && Response.prototype.json) {
    const responseJson = Response.prototype.json;
    Response.prototype.json = function (...args) {
      return Reflect.apply(responseJson, this, args).then(removePlayerAds);
    };
  }
})();
