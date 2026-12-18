/* Сгенерировано fishBot/scripts/export-contract.mjs — не редактировать вручную.
 * Источник: fishBot/src/config/constants.js и game-balance.js.
 * Проверка свежести: npm run contract:check в fishBot.
 */
window.FISHBOT_CONTRACT = {
    "generatedFrom": "fishBot/src/config/constants.js, game-balance.js",
    "itemKindToType": {
        "rod": "ROD",
        "line": "LINE",
        "hook": "HOOK",
        "bait": "BAIT",
        "fish": "FISH",
        "trash": "TRASH",
        "treasure": "TREASURE",
        "artifact": "ARTIFACT",
        "consumable": "CONSUMABLE"
    },
    "inventory": {
        "base": 10,
        "perLevels": 5,
        "maxBonus": 10
    },
    "aquarium": {
        "baseLimit": 10
    },
    "rarity": {
        "common": {
            "label": "Обычная",
            "emoji": "⚪️",
            "hidden": false
        },
        "uncommon": {
            "label": "Необычная",
            "emoji": "🟢",
            "hidden": false
        },
        "rare": {
            "label": "Редкая",
            "emoji": "🔵",
            "hidden": false
        },
        "epic": {
            "label": "Эпическая",
            "emoji": "🟣",
            "hidden": false
        },
        "legendary": {
            "label": "Легендарная",
            "emoji": "🟡",
            "hidden": false
        },
        "mythic": {
            "label": "Мифическая",
            "emoji": "🔴",
            "hidden": false
        },
        "hidden": {
            "label": "Тайная",
            "emoji": "🌑",
            "hidden": true
        }
    }
};
