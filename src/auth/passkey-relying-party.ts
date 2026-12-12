// https://www.w3.org/TR/webauthn-3/#rp-id
export const passkeyRelyingParty = (urls: (string | undefined)[]) => {
  const origins = urls.filter((url): url is string => Boolean(url));
  if (!origins.length) return {};

  const [first, ...rest] = origins.map((url) =>
    new URL(url).hostname.split('.').reverse(),
  );
  const shared: string[] = [];
  for (const [index, label] of first.entries()) {
    if (!rest.every((labels) => labels[index] === label)) break;
    shared.push(label);
  }
  const rpID = shared.reverse().join('.');
  // 只共用頂級網域或完全不共用時，瀏覽器會拒絕每一次註冊與登入
  if (!rpID.includes('.') && rpID !== 'localhost')
    throw new Error(`前後台網址沒有可用的共同網域：${origins.join(', ')}`);

  return { rpID, origin: origins.map((url) => new URL(url).origin) };
};
