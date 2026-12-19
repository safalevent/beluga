/**
 * cm's answer for a repository this sign-in can't read or write (B22-77). The texts are cm 11's own
 * (localization/commontypes.*.txt: RepNotFound, SecurityNoPermFor*Operation; clientcommon.*.txt: "enough
 * permission"), in every language cm ships: en, es, ja, ko, zh-Hans, zh-Hant. Only the words around the
 * placeholders are matched, since {0} is a permission name and {1} a path or repository.
 */
export const NO_ACCESS = new RegExp([
  "repository couldn['’]t be found", 'handle is invalid', 'access denied', "don['’]t have (?:enough |\\S+ )?permissions?\\b",
  'no (?:tiene|hay) permiso', 'no se ha podido encontrar el repositorio',
  '権限がありません', 'リポジトリが見つかりませんでした',
  '권한이 없습니다', '리포지토리를 찾을 수 없습니다',
  '您无权', '没有.{0,60}权限', '无法找到指定的存储库',
  '沒有.{0,60}權限', '不具有.{0,60}權限', '找不到指定的儲存庫',
].join('|'), 'i');
