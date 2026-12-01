// Сгенерировано tools/make-auth.mjs — не редактируй руками.
// Здесь НЕТ паролей: только соль, зашифрованные паролем «сейфы» (wrap, sign)
// и открытые ключи (pub) для проверки подписей.
export const AUTH = {
  "v": 1,
  "kdf": {
    "name": "PBKDF2",
    "hash": "SHA-256",
    "iterations": 600000
  },
  "users": {
    "murk": {
      "salt": "U6AHgTgWsuGvevh43_tSgg",
      "wrap": "PDZXWsVilpHHwb1AN_fX2MlxkwfdQ8KyTlXIH52NfPflV8Ro8TIvfdf5D1dgSdT0vTnDHZjFRUOrcV12",
      "pub": "BEKWPUw-lxgU2sDsx3PVkFlRdl4v-o9pWx6PNG-rVOe1hSGJFRY5WhXftDwvRcAmeRFxg9ubSRd-wi5ibbsmEBY",
      "sign": "p3_YdFbbMn2YCEm4D6kxTulLr7DO-dqq2q9Ao23Gs0GdzLnq-3PEuGGWyLBxTigRCxrFKhZbzvdHY39KDy9OXxxhEqZJ8VOwfh0tr5uhrVzigV3f67oogg_iQTLicZ2UstsQ75jXai-BKw_7oDUVI6pHfj1ToeEjimEbnjRcq909hEIY-gOB0lwx7ORv2zmI8SkVSF1QCyo4OVcN9e61cLvdh8irnQ"
    },
    "rere": {
      "salt": "IDu4kxRF8VISy4HrRxaTxg",
      "wrap": "-35CEAGpjPbeMY1tEftTgoB0fPZgusGr5sUGTzp8z1p8v18rzWOOLVftPtaCYAvTNSg6TCLcFAruukGQ",
      "pub": "BFZoqe5yRlIqgkTOmsIbPjL0jrlvzFC6_LoNALqcE8lxcCoJlyPYpaQfSokAA3qD7aL5pDB9V7dfFwbyOD0-IwU",
      "sign": "nCBBYfrm1T4ravAfxYRsEPXXfJYals9PfqdC9kVXSTGJsmKU270kOGWrkrfp_zG26_KIsP6yzAO_pq9miIqyv-TgKhh4xQBvYW7CmOT4GGfJStcMmz01L1J8-OArEVHxNsIfBGDqXcuj3yDd7h6JjH_jZWnib1w1IOsXoqX6YMZCmaQn-2chv0SCtULzShTATJDmFA923rEANZRq2wfZzIGlSS-upw"
    }
  }
};
