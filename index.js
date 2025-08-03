const fs = require('fs');
const { VK } = require('vk-io');

// === Конфигурация ===
const TOKEN = '';

const ADMINS_FILE = './admins.json';
const FILTER_FILE = './filter.json';
const RULES_FILE = './rules.txt';
const LIMITS_FILE = './limits.json';
const WARNS_FILE = './warns.json';

const vk = new VK({ token: TOKEN });

// === Глобальные уровни доступа ===
const levels = {
    SUPER_ADMIN: 2,
    ADMIN: 1,
    USER: 0
};

// === Загрузка JSON с обработкой ошибок ===
function loadJSON(path, fallback) {
    try {
        if (fs.existsSync(path)) {
            const data = fs.readFileSync(path, 'utf-8');
            return JSON.parse(data);
        }
    } catch (err) {
        console.error(`Ошибка загрузки ${path}:`, err);
    }
    return fallback;
}

function saveJSON(path, data) {
    fs.writeFileSync(path, JSON.stringify(data, null, 2), 'utf-8');
}

// === Данные ===
let admins = loadJSON(ADMINS_FILE, {});
let filteredWords = loadJSON(FILTER_FILE, []);
let limits = loadJSON(LIMITS_FILE, {});
let warns = loadJSON(WARNS_FILE, {});
let rulesText = fs.existsSync(RULES_FILE) ? fs.readFileSync(RULES_FILE, 'utf-8') : 'Правила ещё не заданы.';

// === Вспомогательные функции ===
const timeScales = { s: 1, m: 60, h: 3600, d: 86400 };

function calcDuration(str) {
    const m = str?.match(/^(\d+)([smhd])$/i);
    if (!m) return null;
    return parseInt(m[1]) * timeScales[m[2].toLowerCase()];
}

function nowSec() {
    return Math.floor(Date.now() / 1000);
}

// Красивое оформление пользователя
function userMention(id) {
    return `[id${id}|пользователь]`;
}

// Проверка прав пользователя
function getUserLevel(id) {
    return admins[id] ?? levels.USER;
}

// Ограничение символов в минуту
const CHAR_LIMIT_PER_MIN = 300;

// Обновление лимитов сообщений по символам
function updateLimits(userId, length) {
    const curTime = nowSec();
    if (!limits[userId]) limits[userId] = { symbols: 0, lastReset: curTime };
    if (curTime - limits[userId].lastReset >= 60) {
        limits[userId].symbols = 0;
        limits[userId].lastReset = curTime;
    }
    limits[userId].symbols += length;
    saveJSON(LIMITS_FILE, limits);
    return limits[userId].symbols <= CHAR_LIMIT_PER_MIN;
}

// Работа с варнами
function getWarnKey(peerId, userId) {
    return `${peerId}_${userId}`;
}

function addWarn(peerId, userId, reason, type, adminId) {
    const key = getWarnKey(peerId, userId);
    if (!warns[key]) warns[key] = [];
    warns[key].push({
        timestamp: nowSec(),
        reason,
        type,
        adminId
    });
    saveJSON(WARNS_FILE, warns);
}

function getWarnCount(peerId, userId) {
    const key = getWarnKey(peerId, userId);
    if (!warns[key]) return 0;
    // Считаем только предупреждения (type === 'warn')
    return warns[key].filter(w => w.type === 'warn').length;
}

function getWarnHistory(peerId, userId) {
    const key = getWarnKey(peerId, userId);
    return warns[key] || [];
}

// === Обработка новых сообщений ===
vk.updates.on('message_new', async (ctx) => {
    try {
        const msg = ctx.message;
        const text = msg.text?.trim();
        const senderId = msg.from_id;
        const peerId = msg.peer_id;

        if (!text || !senderId || !peerId) return;

        // Ограничение символов
        if (!updateLimits(senderId, text.length)) {
            return ctx.send(`⚠️ ${userMention(senderId)}, вы превысили лимит символов в минуту (${CHAR_LIMIT_PER_MIN}). Пожалуйста, подождите.`);
        }

        // Фильтрация по словам
        for (const word of filteredWords) {
            if (text.toLowerCase().includes(word.toLowerCase())) {
                return ctx.send(`🚫 Сообщение содержит запрещённое слово "${word}".`);
            }
        }

        // Парсинг команды
        const parts = text.split(/\s+/);
        const cmdRaw = parts[0].toLowerCase();
        const args = parts.slice(1);
        const senderLevel = getUserLevel(senderId);

        // Префикс команд: "/"
        if (!cmdRaw.startsWith('/')) return;

        // Ответ с оформлением
        function reply(msg) {
            return ctx.send(msg);
        }

        // Логируем команду
        console.log(`Команда ${cmdRaw} от ${senderId} (${userMention(senderId)}) в беседе ${peerId}`);

        // Команды
        switch (cmdRaw) {
            case '/help':
                return reply(`📜 *Список команд:*

/help — показать это сообщение
/check — проверить уровень доступа
/addadmin <id> — добавить администратора (только суперадмин)
/make_super_admin <id> — сделать суперадмином (только суперадмин)
/removeadmin <id> — убрать админа (только суперадмин)
/kick <id> — исключить пользователя (админ)
/unkick <id> — вернуть пользователя *(внимание: доступно только вручную!)* (админ)
/warn <id> <причина> — выдать предупреждение (админ)
/warns <id> — посмотреть предупреждения пользователя
/mute <id> <время> — заглушить пользователя (недоступно)
/unmute <id> — снять мут (недоступно)
/addfilter <слово> — добавить слово в фильтр (админ)
/removefilter <слово> — удалить слово из фильтра (админ)
/listfilter — показать слова в фильтре
/setrules <текст> — задать правила (админ)
/rules — показать правила
/test — проверить работу бота
`);

            case '/check':
                return reply(`🛡️ Ваш уровень: ${senderLevel === levels.SUPER_ADMIN ? 'Суперадмин' : senderLevel === levels.ADMIN ? 'Админ' : 'Пользователь'}`);

            case '/addadmin':
                if (senderLevel < levels.SUPER_ADMIN) return reply('❌ Недостаточно прав для добавления администратора.');
                if (args.length < 1) return reply('❗ Укажите ID пользователя.');
                admins[args[0]] = levels.ADMIN;
                saveJSON(ADMINS_FILE, admins);
                return reply(`✅ Пользователь ${userMention(args[0])} назначен администратором.`);

            case '/make_super_admin':
                if (senderLevel < levels.SUPER_ADMIN) return reply('❌ Недостаточно прав для назначения суперадмина.');
                if (args.length < 1) return reply('❗ Укажите ID пользователя.');
                admins[args[0]] = levels.SUPER_ADMIN;
                saveJSON(ADMINS_FILE, admins);
                return reply(`✅ Пользователь ${userMention(args[0])} назначен суперадминистратором.`);

            case '/removeadmin':
                if (senderLevel < levels.SUPER_ADMIN) return reply('❌ Недостаточно прав для снятия администратора.');
                if (args.length < 1) return reply('❗ Укажите ID пользователя.');
                if (admins[args[0]]) {
                    delete admins[args[0]];
                    saveJSON(ADMINS_FILE, admins);
                    return reply(`✅ Пользователь ${userMention(args[0])} снят с должности администратора.`);
                } else {
                    return reply('⚠️ Этот пользователь не является администратором.');
                }

            case '/kick':
                if (senderLevel < levels.ADMIN) return reply('❌ Недостаточно прав для исключения.');
                if (args.length < 1) return reply('❗ Укажите ID пользователя.');
                try {
                    await vk.api.messages.removeChatUser({
                        chat_id: peerId - 2000000000,
                        member_id: Number(args[0])
                    });
                    addWarn(peerId, args[0], 'Кикнут администратором', 'kick', senderId);
                    return reply(`👢 Пользователь ${userMention(args[0])} исключён из беседы.`);
                } catch (e) {
                    console.error('Ошибка при kick:', e);
                    return reply('❌ Не удалось исключить пользователя.');
                }

            case '/unkick':
                if (senderLevel < levels.ADMIN) return reply('❌ Недостаточно прав для возврата пользователя.');
                return reply('⚠️ Извините, бот не может вернуть пользователя автоматически из-за ограничений ВК. Попросите админа добавить его вручную.');

            case '/warn':
                if (senderLevel < levels.ADMIN) return reply('❌ Недостаточно прав для выдачи предупреждений.');
                if (args.length < 2) return reply('❗ Формат: /warn <id> <причина>');
                const warnUserId = args[0];
                const reason = args.slice(1).join(' ');
                addWarn(peerId, warnUserId, reason, 'warn', senderId);

                const warnCount = getWarnCount(peerId, warnUserId);

                let msg = `⚠️ Пользователь ${userMention(warnUserId)} получил предупреждение. Причина: "${reason}". Всего предупреждений: ${warnCount}.`;

                // При 3 предупреждениях — кикаем пользователя
                if (warnCount >= 3) {
                    try {
                        await vk.api.messages.removeChatUser({
                            chat_id: peerId - 2000000000,
                            member_id: Number(warnUserId)
                        });
                        addWarn(peerId, warnUserId, 'Автоматический кик за 3 предупреждения', 'kick', senderId);
                        msg += `\n👢 Пользователь ${userMention(warnUserId)} исключён из беседы автоматически за 3 предупреждения.`;
                    } catch (e) {
                        console.error('Ошибка при автокике:', e);
                        msg += `\n❌ Не удалось автоматически исключить пользователя за 3 предупреждения.`;
                    }
                }

                return reply(msg);

            case '/warns':
                if (args.length < 1) return reply('❗ Укажите ID пользователя для просмотра предупреждений.');
                const userWarns = getWarnHistory(peerId, args[0]);
                if (userWarns.length === 0) return reply(`ℹ️ У пользователя ${userMention(args[0])} нет предупреждений и действий.`);

                let historyMsg = `📋 История предупреждений и действий для ${userMention(args[0])}:\n`;
                userWarns.forEach((w, i) => {
                    const dateStr = new Date(w.timestamp * 1000).toLocaleString('ru-RU');
                    historyMsg += `${i + 1}. [${w.type.toUpperCase()}] ${dateStr}\nПричина: ${w.reason}\nВыдал: ${userMention(w.adminId)}\n\n`;
                });
                return reply(historyMsg.trim());

            case '/mute':
                if (senderLevel < levels.ADMIN) return reply('❌ Недостаточно прав для мута.');
                return reply('⚠️ К сожалению, функция мута пользователей в беседе через VK API недоступна.');

            case '/unmute':
                if (senderLevel < levels.ADMIN) return reply('❌ Недостаточно прав для размутирования.');
                return reply('⚠️ К сожалению, функция размутирования пользователей в беседе через VK API недоступна.');

            case '/addfilter':
                if (senderLevel < levels.ADMIN) return reply('❌ Недостаточно прав для управления фильтром.');
                if (args.length < 1) return reply('❗ Укажите слово для добавления в фильтр.');
                if (filteredWords.includes(args[0].toLowerCase())) {
                    return reply('⚠️ Это слово уже в фильтре.');
                }
                filteredWords.push(args[0].toLowerCase());
                saveJSON(FILTER_FILE, filteredWords);
                return reply(`✅ Слово "${args[0]}" добавлено в фильтр.`);

            case '/removefilter':
                if (senderLevel < levels.ADMIN) return reply('❌ Недостаточно прав для управления фильтром.');
                if (args.length < 1) return reply('❗ Укажите слово для удаления из фильтра.');
                const idx = filteredWords.indexOf(args[0].toLowerCase());
                if (idx === -1) return reply('⚠️ Это слово не найдено в фильтре.');
                filteredWords.splice(idx, 1);
                saveJSON(FILTER_FILE, filteredWords);
                return reply(`✅ Слово "${args[0]}" удалено из фильтра.`);

            case '/listfilter':
                if (filteredWords.length === 0) return reply('📭 Фильтр пуст.');
                return reply('🚫 Слова в фильтре:\n' + filteredWords.join(', '));

            case '/setrules':
                if (senderLevel < levels.ADMIN) return reply('❌ Недостаточно прав для задания правил.');
                const newRules = args.join(' ');
                if (!newRules) return reply('❗ Укажите текст правил.');
                fs.writeFileSync(RULES_FILE, newRules, 'utf-8');
                rulesText = newRules;
                return reply('✅ Правила обновлены.');

            case '/rules':
                return reply(`📜 Правила беседы:\n${rulesText}`);

            case '/test':
                return reply('✅ Бот работает.');

            default:
                return; // Неизвестная команда
        }
    } catch (err) {
        console.error('Ошибка обработки сообщения:', err);
    }
});

// Запуск бота
vk.updates.start().then(() => {
    console.log('Бот запущен');
}).catch(console.error);
