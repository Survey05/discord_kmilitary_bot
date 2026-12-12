const fs = require('fs');
const path = require('path');
const dayjs = require('dayjs');

const dataPath = path.join(__dirname, '..', 'data', 'vacation.json');
const DATE_FORMAT = 'YYYY-MM-DD';
const MAX_VACATION_DAYS = 365;
const MAX_MESSAGE_LENGTH = 2000;

function isValidDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && dayjs(value).format(DATE_FORMAT) === value;
}

function addDays(date, days) {
  return dayjs(date).add(days, 'day').format(DATE_FORMAT);
}

function normalizeVacations(name, value) {
  const vacations = [];
  for (const raw of Array.isArray(value) ? value : [value]) {
    const startDate = dayjs(raw.startDate).format(DATE_FORMAT);
    const returnDate = dayjs(raw.returnDate).format(DATE_FORMAT);
    if (!isValidDate(startDate) || !isValidDate(returnDate) || startDate > returnDate) {
      console.warn(`⚠️ 잘못된 휴가 정보 제외됨: ${name}`, raw);
      continue;
    }
    vacations.push({ startDate, returnDate });
  }
  return mergeVacations(vacations);
}

function loadVacationData() {
  if (!fs.existsSync(dataPath)) return {};
  const text = fs.readFileSync(dataPath, 'utf8').trim();
  if (!text) return {};
  return Object.fromEntries(
    Object.entries(JSON.parse(text)).map(([name, value]) => [name, normalizeVacations(name, value)])
  );
}

function saveVacationData(data) {
  fs.writeFileSync(dataPath, JSON.stringify(data, null, 2));
}

function mergeVacations(vacations) {
  const sorted = [...vacations].sort((a, b) => a.startDate.localeCompare(b.startDate));
  const merged = [];
  for (const vacation of sorted) {
    const last = merged[merged.length - 1];
    if (last && vacation.startDate <= last.returnDate) {
      if (vacation.returnDate > last.returnDate) last.returnDate = vacation.returnDate;
    } else {
      merged.push({ ...vacation });
    }
  }
  return merged;
}

function removePeriod(vacations, from, to) {
  return vacations.flatMap(({ startDate, returnDate }) => {
    if (returnDate < from || startDate > to) return [{ startDate, returnDate }];
    const rest = [];
    if (startDate < from) rest.push({ startDate, returnDate: addDays(from, -1) });
    if (returnDate > to) rest.push({ startDate: addDays(to, 1), returnDate });
    return rest;
  });
}

function getMonths(vacations) {
  const months = new Set();
  for (const { startDate, returnDate } of vacations) {
    let month = dayjs(startDate).startOf('month');
    while (month.format(DATE_FORMAT) <= returnDate) {
      months.add(month.format('YYYY-MM'));
      month = month.add(1, 'month');
    }
  }
  return [...months].sort();
}

function renderMonth(month, vacations) {
  const first = dayjs(`${month}-01`);
  const cells = Array(first.day()).fill('    ');

  for (let day = 1; day <= first.daysInMonth(); day++) {
    const date = `${month}-${String(day).padStart(2, '0')}`;
    const onVacation = vacations.some(v => v.startDate <= date && date <= v.returnDate);
    const label = String(day).padStart(2, ' ');
    cells.push(onVacation ? `[${label}]` : ` ${label} `);
  }

  const lines = [' Su  Mo  Tu  We  Th  Fr  Sa'];
  for (let i = 0; i < cells.length; i += 7) {
    lines.push(cells.slice(i, i + 7).join('').trimEnd());
  }
  return `**${first.format('YYYY년 M월')}**\n\`\`\`\n${lines.join('\n')}\n\`\`\``;
}

function splitMessages(blocks) {
  const messages = [];
  let current = '';
  for (const block of blocks) {
    if (current && current.length + 1 + block.length > MAX_MESSAGE_LENGTH) {
      messages.push(current);
      current = block;
    } else {
      current = current ? `${current}\n${block}` : block;
    }
  }
  if (current) messages.push(current);
  return messages;
}

function getPeriodError(from, to) {
  if (!isValidDate(from) || !isValidDate(to)) {
    return '날짜를 YYYY-MM-DD 형식으로 정확히 입력해주세요.';
  }
  if (from > to) return '시작일이 종료일보다 늦을 수 없습니다.';
  return null;
}

module.exports = async function(interaction) {
  const { commandName, options } = interaction;
  if (!['휴가등록', '휴가', '휴가삭제'].includes(commandName)) return;

  const vacationData = loadVacationData();
  const name = options.getString('이름');
  const vacations = vacationData[name] ?? [];

  if (commandName === '휴가등록') {
    const startDate = options.getString('휴가시작일');
    const returnDate = options.getString('자대복귀일');

    const error = getPeriodError(startDate, returnDate);
    if (error) return interaction.reply({ content: error, ephemeral: true });

    if (dayjs(returnDate).diff(startDate, 'day') >= MAX_VACATION_DAYS) {
      return interaction.reply({
        content: `휴가는 한 번에 최대 ${MAX_VACATION_DAYS}일까지 등록할 수 있습니다.`,
        ephemeral: true
      });
    }

    vacationData[name] = mergeVacations([...vacations, { startDate, returnDate }]);
    saveVacationData(vacationData);

    return interaction.reply(`${name}님의 휴가가 등록되었습니다.\n휴가기간: \`${startDate} ~ ${returnDate}\``);
  }

  if (vacations.length === 0) {
    return interaction.reply({ content: `${name}님의 휴가 정보가 없습니다.`, ephemeral: true });
  }

  if (commandName === '휴가') {
    const [firstMessage, ...restMessages] = splitMessages([
      `${name}님의 휴가 (\`[ ]\` 표시가 휴가입니다)`,
      ...vacations.map(v => `> \`${v.startDate} ~ ${v.returnDate}\``),
      ...getMonths(vacations).map(month => renderMonth(month, vacations)),
    ]);

    await interaction.reply(firstMessage);
    for (const message of restMessages) await interaction.followUp(message);
    return;
  }

  if (commandName === '휴가삭제') {
    const from = options.getString('삭제시작일');
    const to = options.getString('삭제종료일');

    const error = getPeriodError(from, to);
    if (error) return interaction.reply({ content: error, ephemeral: true });

    if (!vacations.some(v => v.startDate <= to && v.returnDate >= from)) {
      return interaction.reply({ content: '해당 기간에 등록된 휴가가 없습니다.', ephemeral: true });
    }

    const remaining = removePeriod(vacations, from, to);
    if (remaining.length > 0) vacationData[name] = remaining;
    else delete vacationData[name];
    saveVacationData(vacationData);

    return interaction.reply(`${name}님의 휴가가 삭제되었습니다.\n삭제기간: \`${from} ~ ${to}\``);
  }
}
