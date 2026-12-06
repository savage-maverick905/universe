#!/usr/bin/env python3
"""Makes the FAKE statements used by tests/finance-statement.test.js. All names, numbers and amounts are invented.
Needs: pip install reportlab openpyxl, and `qpdf` for the compressed variant. Run from this folder: python3 make.py
The expected rows live in EXPECTED below and are written to expected.json, which the tests read."""
import json, subprocess, datetime
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
import openpyxl
from openpyxl.styles import numbers

# (date, description, amount in kobo-free naira string, direction)  direction: out / in
ROWS = [
    ('2026-11-03', 'Transfer to ADA OBI', '2,500.00', 'out'),
    ('2026-11-03', 'Airtime purchase MTN 08031234567', '1,000.00', 'out'),
    ('2026-11-04', 'Salary from ACME LTD NOVEMBER', '250,000.00', 'in'),
    ('2026-11-05', 'POS payment SHOPRITE IKEJA CITY MALL LAGOS NIGERIA REF 99812', '18,400.50', 'out'),
    ('2026-11-06', 'Transfer from CHIDI OKAFOR', '15,000.00', 'in'),
    ('2026-11-07', 'Bolt ride', '3,200.00', 'out'),
    ('2026-11-08', 'DSTV subscription', '9,800.00', 'out'),
    ('2026-11-09', 'Electricity token', '5,000.00', 'out'),
    ('2026-11-10', 'Transfer to MUM', '20,000.00', 'out'),
    ('2026-11-11', 'Refund from JUMIA', '4,500.00', 'in'),
    ('2026-11-12', 'Data bundle 5GB', '2,000.00', 'out'),
    ('2026-11-13', 'Netflix', '4,400.00', 'out'),
]
OPENING = 100000_00


def kobo(s):
    return int(round(float(s.replace(',', '')) * 100))


def with_balances():
    bal, out = OPENING, []
    for d, desc, amt, dr in ROWS:
        bal += kobo(amt) if dr == 'in' else -kobo(amt)
        out.append((d, desc, amt, dr, f'{bal / 100:,.2f}'))
    return out


def wrap(text, n=34):
    words, lines, cur = text.split(), [], ''
    for w in words:
        if len(cur) + len(w) + 1 > n and cur:
            lines.append(cur); cur = w
        else:
            cur = f'{cur} {w}'.strip()
    return lines + [cur]


def table_pdf(path, cols, fmt_row, header_note='', font='Helvetica', per_page=8, naira=False):
    """cols: list of (title, x, align, width_chars). fmt_row(row) -> list of cell strings aligned with cols (description may wrap)."""
    c = canvas.Canvas(path, pagesize=A4)
    W, H = A4
    rows = with_balances()
    pages = [rows[i:i + per_page] for i in range(0, len(rows), per_page)]
    for pi, chunk in enumerate(pages):
        y = H - 60
        c.setFont(font, 14); c.drawString(40, y, 'Account Statement'); y -= 18
        if pi == 0:
            c.setFont(font, 9)
            for line in ['Account name: TEST USER', 'Account number: 0123456789', f'Opening balance: {OPENING / 100:,.2f}', header_note]:
                c.drawString(40, y, line); y -= 12
        y -= 14
        c.setFont(font, 8)
        for title, x, align, _ in cols:
            (c.drawRightString if align == 'r' else c.drawString)(x, y, title)
        y -= 6; c.line(40, y, W - 40, y); y -= 14
        for row in chunk:
            cells = fmt_row(row)
            desc_i = next(i for i, col in enumerate(cols) if col[0].lower() in ('description', 'narration', 'remarks', 'details'))
            desc_lines = wrap(cells[desc_i])
            for li, dl in enumerate(desc_lines):
                for ci, (title, x, align, _) in enumerate(cols):
                    if li == 0 or ci == desc_i:
                        txt = dl if ci == desc_i else cells[ci]
                        if txt:
                            (c.drawRightString if align == 'r' else c.drawString)(x, y, txt)
                y -= 11
            y -= 5
        c.setFont(font, 7); c.drawString(40, 30, f'Page {pi + 1} of {len(pages)}   This statement is computer generated.')
        c.showPage()
    c.save()


def make_pdfs():
    # 1. Separate Debit / Credit columns, "Trans. Time" with seconds, repeated header, right aligned numbers (wallet style)
    cols = [('Trans. Time', 40, 'l', 0), ('Value Date', 125, 'l', 0), ('Description', 190, 'l', 0), ('Debit(N)', 400, 'r', 0), ('Credit(N)', 455, 'r', 0), ('Balance(N)', 515, 'r', 0)]
    table_pdf('wallet-debit-credit.pdf', cols, lambda r: [r[0] + ' 14:22:10', r[0], r[1], r[2] if r[3] == 'out' else '', r[2] if r[3] == 'in' else '', r[4]])
    # 2. Bank style: dd-Mon-yyyy, Debits / Credits, Remarks, a Reference column in between
    def dmon(d):
        return datetime.date.fromisoformat(d).strftime('%d-%b-%Y')
    cols = [('Trans Date', 40, 'l', 0), ('Reference', 105, 'l', 0), ('Remarks', 180, 'l', 0), ('Debits', 400, 'r', 0), ('Credits', 455, 'r', 0), ('Balance', 515, 'r', 0)]
    table_pdf('bank-debits-credits.pdf', cols, lambda r: [dmon(r[0]), 'FT' + str(abs(hash(r[1])) % 10**8).zfill(8), r[1], r[2] if r[3] == 'out' else '', r[2] if r[3] == 'in' else '', r[4]])
    # 3. Money in / Money out, dd/mm/yy
    def short(d):
        return datetime.date.fromisoformat(d).strftime('%d/%m/%y')
    cols = [('Date', 40, 'l', 0), ('Details', 100, 'l', 0), ('Money in', 400, 'r', 0), ('Money out', 460, 'r', 0), ('Balance', 540, 'r', 0)]
    table_pdf('money-in-out.pdf', cols, lambda r: [short(r[0]), r[1], r[2] if r[3] == 'in' else '', r[2] if r[3] == 'out' else '', r[4]])
    # 4. One signed Amount column and no Debit/Credit at all
    cols = [('Date', 40, 'l', 0), ('Narration', 110, 'l', 0), ('Amount', 440, 'r', 0), ('Balance', 520, 'r', 0)]
    table_pdf('signed-amount.pdf', cols, lambda r: [r[0], r[1], ('-' if r[3] == 'out' else '+') + r[2], r[4]])
    # 5. A real TrueType font with the Naira sign (embedded subset + ToUnicode), amounts written with the symbol
    pdfmetrics.registerFont(TTFont('DejaVu', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'))
    cols = [('Date', 40, 'l', 0), ('Description', 110, 'l', 0), ('Debit (₦)', 400, 'r', 0), ('Credit (₦)', 455, 'r', 0), ('Balance (₦)', 520, 'r', 0)]
    table_pdf('truetype-naira.pdf', cols, lambda r: [r[0], r[1], '₦' + r[2] if r[3] == 'out' else '', '₦' + r[2] if r[3] == 'in' else '', '₦' + r[4]], font='DejaVu')
    # 6. Same as 1 but with compressed object streams (what modern PDF tools write)
    subprocess.run(['qpdf', '--object-streams=generate', '--compress-streams=y', '--stream-data=compress', 'wallet-debit-credit.pdf', 'wallet-objstm.pdf'], check=True)
    # 7. Password protected
    c = canvas.Canvas('protected.pdf', pagesize=A4)
    c.setEncrypt('secret'); c.drawString(40, 700, 'Date Debit Credit Balance'); c.save()
    # 8. A "scan": no text at all
    c = canvas.Canvas('scan.pdf', pagesize=A4); c.rect(40, 40, 300, 300); c.save()
    # 9. Not a statement: text but no table
    c = canvas.Canvas('letter.pdf', pagesize=A4); c.drawString(40, 700, 'Dear customer, thank you for banking with us.'); c.drawString(40, 680, 'Your card ending 1234 has been renewed.'); c.save()


def make_type0():
    """A hand-made PDF whose font is Type0 / Identity-H with a ToUnicode map (2-byte glyph codes), like many bank PDF engines write."""
    chars = sorted(set('Date Description Debit Credit Balance 2026-11-03 Rice 1,500.00 5,000.00 3,500.00 Salary 10,000.00 0123456789-,.'))
    code = {ch: 0x0100 + i for i, ch in enumerate(chars)}
    def hexs(t): return '<' + ''.join(f'{code[ch]:04X}' for ch in t) + '>'
    cmap = ['/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Adobe-Identity-UCS def /CMapType 2 def',
            '1 begincodespacerange <0000> <FFFF> endcodespacerange', f'{len(chars)} beginbfchar'] + [f'<{code[ch]:04X}> <{ord(ch):04X}>' for ch in chars] + ['endbfchar', 'endcmap end end']
    cm = '\n'.join(cmap)
    cells = [(40, 'Date'), (140, 'Description'), (330, 'Debit'), (400, 'Credit'), (470, 'Balance'),
             (40, '2026-11-03'), (140, 'Rice'), (330, '1,500.00'), (470, '8,500.00'),
             (40, '2026-11-03'), (140, 'Salary'), (400, '10,000.00'), (470, '18,500.00')]
    ys = [700] * 5 + [680] * 4 + [660] * 4
    content = 'BT /F1 9 Tf\n' + '\n'.join(f'1 0 0 1 {x} {y} Tm {hexs(t)} Tj' for (x, t), y in zip(cells, ys)) + '\nET'
    widths = ' '.join(f'{code[ch]} [{600 if ch.isdigit() else 500}]' for ch in chars)
    objs = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        f'<< /Length {len(content)} >>\nstream\n{content}\nendstream',
        '<< /Type /Font /Subtype /Type0 /BaseFont /TestFont /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 7 0 R >>',
        f'<< /Type /Font /Subtype /CIDFontType2 /BaseFont /TestFont /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 500 /W [{widths}] >>',
        f'<< /Length {len(cm)} >>\nstream\n{cm}\nendstream',
    ]
    out, offs = '%PDF-1.4\n', []
    for i, o in enumerate(objs, 1):
        offs.append(len(out.encode('latin1'))); out += f'{i} 0 obj\n{o}\nendobj\n'
    x = len(out.encode('latin1'))
    out += f'xref\n0 {len(objs) + 1}\n0000000000 65535 f \n' + ''.join(f'{o:010d} 00000 n \n' for o in offs) + f'trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{x}\n%%EOF\n'
    open('type0-identity.pdf', 'wb').write(out.encode('latin1'))


def make_xlsx():
    rows = with_balances()
    # 1. Title rows on top, real date cells (dd/mm/yyyy format), numeric Debit / Credit, text description
    wb = openpyxl.Workbook(); ws = wb.active; ws.title = 'Statement'
    ws['A1'] = 'Account Statement'; ws['A2'] = 'Account: TEST USER 0123456789'
    ws.append([]); ws.append([])
    ws.append(['Date', 'Narration', 'Debit', 'Credit', 'Balance'])
    for d, desc, amt, dr, bal in rows:
        ws.append([datetime.date.fromisoformat(d), desc, float(amt.replace(',', '')) if dr == 'out' else None, float(amt.replace(',', '')) if dr == 'in' else None, float(bal.replace(',', ''))])
    for r in range(6, 6 + len(rows)):
        ws.cell(r, 1).number_format = 'dd/mm/yyyy'
    ws.append([]); ws.append(['Total'])
    wb2 = wb.create_sheet('Notes'); wb2['A1'] = 'nothing here'
    wb.save('debit-credit.xlsx')
    # 2. Everything as text: dates "03-Nov-2026", amounts "₦1,500.00", one signed Amount column, header in row 1
    wb = openpyxl.Workbook(); ws = wb.active
    ws.append(['Transaction Date', 'Description', 'Amount', 'Balance'])
    for d, desc, amt, dr, bal in rows:
        ws.append([datetime.date.fromisoformat(d).strftime('%d-%b-%Y'), desc, ('-' if dr == 'out' else '') + '₦' + amt, '₦' + bal])
    wb.save('text-amounts.xlsx')
    # 3. Money in / Money out as text with a Type-like Category column to ignore
    wb = openpyxl.Workbook(); ws = wb.active
    ws.append(['Date/Time', 'Money in', 'Money out', 'Category', 'To/From', 'Description', 'Balance'])
    for d, desc, amt, dr, bal in rows:
        ws.append([datetime.date.fromisoformat(d).strftime('%d/%m/%Y 14:22'), amt if dr == 'in' else '', amt if dr == 'out' else '', 'Other', 'SOME PERSON', desc, bal])
    wb.save('money-in-out.xlsx')


def main():
    make_pdfs(); make_type0(); make_xlsx()
    exp = [{'date': d, 'description': desc, 'amount': amt.replace(',', ''), 'type': 'expense' if dr == 'out' else 'income'} for d, desc, amt, dr in ROWS]
    json.dump(exp, open('expected.json', 'w'), indent=1, ensure_ascii=False)
    print('ok')


if __name__ == '__main__':
    main()
