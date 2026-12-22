/* Сгенерировано fishBot/scripts/export-contract.mjs — не редактировать вручную.
 * Источник: fishBot/src/config/aquarium-trophy-types.js.
 * Проверка свежести: npm run contract:check в fishBot.
 */
export const TROPHY_TYPES = {
    "trophy_midwater": {
        "role": "Трофей",
        "pearlBase": 100,
        "profile": {
            "depth": [
                0.35,
                0.65
            ],
            "cruise": 7,
            "burst": 7,
            "turn": 1.5,
            "wander": 0.25,
            "curiosity": 40,
            "fear": 40,
            "schooling": 0,
            "tailHz": 0.45,
            "amp": 0.03,
            "noBurst": true,
            "reactive": true,
            "flipCooldown": 20
        }
    },
    "trophy_bottom": {
        "role": "Трофей",
        "pearlBase": 100,
        "profile": {
            "depth": [
                0.93,
                0.96
            ],
            "cruise": 32,
            "burst": 32,
            "turn": 5,
            "wander": 0.6,
            "curiosity": 90,
            "fear": 110,
            "schooling": 0,
            "tailHz": 2.2,
            "amp": 0.04,
            "noBurst": true,
            "isWalker": true
        }
    }
};
