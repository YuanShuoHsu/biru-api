export const roundMoney = (amount: number) => Math.round(amount * 100) / 100;

export const currencyFormat = (lang: string, currency: string) =>
  new Intl.NumberFormat(lang, {
    currency,
    style: 'currency',
    trailingZeroDisplay: 'stripIfInteger',
  });
