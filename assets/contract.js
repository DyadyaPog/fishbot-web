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
        "trash": "FISH",
        "treasure": "FISH",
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
    },
    "equipment": {
        "rod": {
            "label": "Удилище",
            "emoji": "🎣"
        },
        "line": {
            "label": "Леска",
            "emoji": "🧵"
        },
        "hook": {
            "label": "Крючок",
            "emoji": "🪝"
        },
        "bait": {
            "label": "Наживка",
            "emoji": "🪱"
        },
        "consumable": {
            "label": "Расходник",
            "emoji": "🧪"
        },
        "equipment": {
            "label": "Снаряжение",
            "emoji": "⚔️"
        }
    },
    "loot": {
        "fish": {
            "label": "Рыба",
            "emoji": " Joel "
        },
        "trash": {
            "label": "Мусор",
            "emoji": "🟤"
        },
        "treasure": {
            "label": "Сокровище",
            "emoji": "🪎"
        },
        "empty": {
            "label": "Пустота",
            "emoji": "💨"
        }
    },
    "artifactTypes": {
        "catch": {
            "label": "Улов",
            "emoji": "🎣"
        },
        "treasure": {
            "label": "Клад",
            "emoji": "🪎"
        },
        "luck": {
            "label": "Удача",
            "emoji": "🍀"
        },
        "gold": {
            "label": "Доход",
            "emoji": "💰"
        },
        "comfort": {
            "label": "Удобство",
            "emoji": "🧰"
        },
        "mystic": {
            "label": "Мистика",
            "emoji": "🌀"
        }
    },
    "keys": {
        "rarities": [
            "common",
            "uncommon",
            "rare",
            "epic",
            "legendary",
            "mythic",
            "starter"
        ],
        "equipment": [
            "rod",
            "line",
            "hook",
            "bait",
            "consumable",
            "equipment"
        ],
        "loot": [
            "fish",
            "trash",
            "treasure",
            "empty"
        ],
        "artifactTypes": [
            "catch",
            "treasure",
            "luck",
            "gold",
            "comfort",
            "mystic"
        ]
    }
};
