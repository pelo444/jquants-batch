#!/usr/bin/env python3
"""
NBIM(ノルウェー政府年金基金)の日本株保有 Excel(.xlsx) → CSV 変換ツール

【何をするか】
  https://www.nbim.no/en/investments/all-investments/ で国=Japan・資産=Equity に絞って
  落とした Excel を、NBIM_EQUITY_HOLDING_STG に投入できる CSV にする。
  DBへの投入は src/loadNbim.js が行う(裁定取引残高と同じ分け方)。

【ファイル名の約束(重要)】
  Excel の中には基準日が無い。ファイル名を nbim_jp_YYYYMMDD.xlsx(基準日)にしてから置くこと。
  基準日はファイル名からだけ取る。12/31 は FY(年末)、6/30 は H1(半期)。それ以外の日付はエラー。
  nbim_jp_20260630_ja.xlsx のように後ろに何か付いたファイル(手で列を足したもの)は読まない。

【依存なし】
  .xlsx は zip の中の XML なので標準ライブラリだけで読む。openpyxl 等は要らない。
  NBIM の Excel は1シート・6列だけの単純な形なので、それで足りる。

【使い方】
  python3 scripts/convert-nbim-xlsx.py ~/apps/jquants/manual_dl_datas/NBIM --out ~/apps/jquants/manual_dl_datas/nbim_holding.csv
  python3 scripts/convert-nbim-xlsx.py ~/apps/jquants/manual_dl_datas/NBIM --inspect   基準日ごとの件数だけ表示

【列】(2016〜2026年の11本で確認。全年同じ6列)
  company / value (NOK) / sector / ownership / country / incorporation country
  value (NOK) は文字列で入っている。ownership は % (1.55 = 1.55%)。
"""

import argparse
import csv
import os
import re
import sys
import zipfile
import xml.etree.ElementTree as ET

NS = {'m': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
RNS = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id'
EXPECTED_HEADER = ['company', 'value (NOK)', 'sector', 'ownership', 'country', 'incorporation country']
CSV_HEADER = ['as_of_date', 'period_type', 'company_name_en', 'market_value_nok', 'sector',
              'ownership_pct', 'country', 'incorporation_country', 'src_file']
FILE_RE = re.compile(r'^nbim_jp_(\d{4})(\d{2})(\d{2})\.xlsx$')


def col_index(ref):
    letters = re.match(r'[A-Z]+', ref).group(0)
    n = 0
    for ch in letters:
        n = n * 26 + (ord(ch) - 64)
    return n - 1


def read_first_sheet(path):
    """1枚目のシートを行のリスト(文字列のリスト)で返す"""
    with zipfile.ZipFile(path) as z:
        shared = []
        if 'xl/sharedStrings.xml' in z.namelist():
            root = ET.fromstring(z.read('xl/sharedStrings.xml'))
            for si in root.findall('m:si', NS):
                shared.append(''.join(t.text or '' for t in si.iter('{%s}t' % NS['m'])))
        wb = ET.fromstring(z.read('xl/workbook.xml'))
        rid = wb.find('m:sheets/m:sheet', NS).get(RNS)
        rels = ET.fromstring(z.read('xl/_rels/workbook.xml.rels'))
        target = next(r.get('Target') for r in rels if r.get('Id') == rid)
        target = target.lstrip('/')
        if not target.startswith('xl/'):
            target = 'xl/' + target
        sheet = ET.fromstring(z.read(target))

    rows = []
    for row in sheet.findall('m:sheetData/m:row', NS):
        vals = {}
        for c in row.findall('m:c', NS):
            t = c.get('t')
            if t == 'inlineStr':
                v = ''.join(x.text or '' for x in c.iter('{%s}t' % NS['m']))
            else:
                ve = c.find('m:v', NS)
                v = ve.text if ve is not None else ''
                if t == 's':
                    v = shared[int(v)]
            vals[col_index(c.get('r'))] = (v or '').strip()
        if vals:
            rows.append([vals.get(i, '') for i in range(max(vals) + 1)])
    return rows


def convert_file(path):
    name = os.path.basename(path)
    m = FILE_RE.match(name)
    y, mo, d = m.groups()
    if (mo, d) == ('12', '31'):
        period = 'FY'
    elif (mo, d) == ('06', '30'):
        period = 'H1'
    else:
        raise ValueError(f'{name}: 基準日が 12/31 でも 6/30 でもありません')
    as_of = f'{y}-{mo}-{d}'

    rows = read_first_sheet(path)
    header = rows[0][:6]
    if header != EXPECTED_HEADER:
        raise ValueError(f'{name}: 見出しが想定と違います: {header}')

    out, warnings, seen = [], [], set()
    for i, r in enumerate(rows[1:], start=2):
        r = (r + [''] * 6)[:6]
        company, value, sector, own, country, inc = r
        if company == '':
            continue
        if company in seen:
            raise ValueError(f'{name} {i}行目: 社名が重複しています: {company}')
        seen.add(company)
        try:
            v = int(value)
            o = float(own)
        except ValueError:
            raise ValueError(f'{name} {i}行目: 数値でない値があります: value={value!r} ownership={own!r}')
        if v < 0 or not (0 <= o <= 100):
            raise ValueError(f'{name} {i}行目: 値の範囲がおかしい: value={v} ownership={o}')
        if country != 'Japan':
            warnings.append(f'{name} {i}行目: country が Japan ではありません: {company} / {country}')
        out.append([as_of, period, company, v, sector, own, country, inc, name])
    if len(out) < 500:
        warnings.append(f'{name}: 件数が {len(out)} 件と少ない(過去分は1,000〜1,600件)')
    return as_of, out, warnings


def main():
    ap = argparse.ArgumentParser(description='NBIM 日本株保有 Excel → CSV')
    ap.add_argument('src', help='nbim_jp_YYYYMMDD.xlsx のあるディレクトリ、またはファイル')
    ap.add_argument('--out', help='出力CSV(省略時は標準出力)')
    ap.add_argument('--inspect', action='store_true', help='基準日ごとの件数だけ表示する')
    a = ap.parse_args()

    if os.path.isdir(a.src):
        files = sorted(os.path.join(a.src, f) for f in os.listdir(a.src) if FILE_RE.match(f))
    else:
        if not FILE_RE.match(os.path.basename(a.src)):
            sys.exit(f'ファイル名が nbim_jp_YYYYMMDD.xlsx ではありません: {a.src}')
        files = [a.src]
    if not files:
        sys.exit(f'nbim_jp_YYYYMMDD.xlsx が見つかりません: {a.src}')

    all_rows, all_warn = [], []
    for f in files:
        as_of, rows, warns = convert_file(f)
        all_rows += rows
        all_warn += warns
        total = sum(r[3] for r in rows)
        print(f'{as_of} {rows[0][1]}  {len(rows):>5}件  時価合計 {total / 1e9:,.1f} 十億NOK  ({os.path.basename(f)})',
              file=sys.stderr)
    for w in all_warn:
        print(f'注意: {w}', file=sys.stderr)
    if a.inspect:
        return

    fh = open(a.out, 'w', newline='', encoding='utf-8') if a.out else sys.stdout
    w = csv.writer(fh)
    w.writerow(CSV_HEADER)
    w.writerows(all_rows)
    if a.out:
        fh.close()
        print(f'{len(all_rows)}件を書きました: {a.out}', file=sys.stderr)


if __name__ == '__main__':
    main()
