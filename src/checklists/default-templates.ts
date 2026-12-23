import type {
  ChecklistTemplateItemInputDto,
  CreateChecklistTemplateDto,
} from './dto/checklist-template.dto.js';

const checks = (...labels: string[]): ChecklistTemplateItemInputDto[] =>
  labels.map((label) => ({ label, type: 'check' }));

// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=L0040122&flno=4
const fridge = (label: string): ChecklistTemplateItemInputDto => ({
  label,
  type: 'number',
  unit: '°C',
  minValue: 0,
  maxValue: 7,
});
const freezer = (label: string): ChecklistTemplateItemInputDto => ({
  label,
  type: 'number',
  unit: '°C',
  maxValue: -18,
});

// https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=L0040122&flno=5
const fryingOil: ChecklistTemplateItemInputDto = {
  label: '撈掉炸油裡的油渣，趁油還在油炸溫度時測總極性化合物',
  type: 'number',
  unit: '%',
  minValue: 0,
  // 達 25% 就要換油，而上限本身算合格
  maxValue: 24.9,
};

const cash = (label: string): ChecklistTemplateItemInputDto => ({
  label,
  type: 'number',
  unit: '元',
  minValue: 0,
});

export const DEFAULT_CHECKLIST_TEMPLATES: CreateChecklistTemplateDto[] = [
  {
    name: '開店',
    timing: 'opening',
    items: [
      ...checks('開照明、空調和排油煙機'),
      fridge('吧台冷藏溫度'),
      freezer('吧台冷凍溫度'),
      fridge('廚房冷藏溫度'),
      freezer('廚房冷凍溫度'),
      ...checks(
        '開咖啡機和磨豆機，預熱完再試做一杯',
        '確認製冰機有冰，出冰口乾淨',
        '檢查牛奶、食材和備料的日期，過期的丟掉；系統沒有自動報廢的才登記',
        '確認洗手台有水、洗手乳和擦手紙',
        '看炸油的顏色、氣味和油量，要換就整鍋換',
        '擦吧台、桌面和座位區，確認回收檯是空的',
        '看每張桌子的 QR code 桌卡有沒有不見或褪色',
        '打開「訂單看板」和「廚房出單」，在「廚房出單」按「開始」',
        '確認取餐看板有畫面，發票機有電、有紙',
        '把賣完的品項改成「售完」，補到貨的改回「供應中」',
      ),
      cash('點錢櫃現金'),
    ],
  },
  {
    name: '打烊',
    timing: 'closing',
    items: [
      ...checks(
        '確認今天的訂單都處理完，已交給客人的都按「設為已送達」',
        '確認座位區和洗手間沒有客人',
        '收回收檯的餐具，全部洗淨、消毒、晾乾後收好',
        '清洗咖啡機的沖煮頭和蒸氣管',
        '清洗磨豆機的豆槽，擦乾',
        '清洗果汁機、慢磨機、均質機和刷茶器',
        '照說明書清洗、消毒製冰機的外蓋、出冰口和滴水盤',
      ),
      fryingOil,
      ...checks(
        '等炸油冷卻到說明書寫的安全溫度，濾油，再洗炸籃和機器外面',
        '丟掉只能放當天的茶湯和備料並登記報廢，其他寫上日期、蓋好放回冰箱',
        '擦乾淨爐台、烤箱和微波爐裡面',
        '洗水槽，清掉排水口的殘渣',
        '掃拖座位區、吧台和廚房的地板',
        '倒垃圾、廚餘和回收，洗乾淨垃圾桶並蓋好',
        '再看一次冰箱，門有關好、溫度正常',
      ),
      cash('點錢櫃現金，點完留下固定的零錢，其餘上鎖收好'),
      ...checks(
        '關掉爐台、油炸機、烤箱、排油煙機、照明和空調，冰箱、製冰機和網路設備不關',
        '門窗上鎖',
      ),
    ],
  },
];
