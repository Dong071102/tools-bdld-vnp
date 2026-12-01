import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTraceDetailHtml } from './vnpost-client.js';

const SAMPLE_HTML = `
<html><body>
  <table>
    <tr><td>Bưu gửi/Bản kê BĐ10</td><td>Mã khách hàng</td></tr>
    <tr><td>Mã đơn hàng/Số hiệu của khách hàng</td><td>Số hiệu túi</td></tr>
  </table>
  <table>
    <tr>
      <td>223428 - KHL Gia Bình (PORTAL) - VN - VIETNAM</td>
      <td>67 - Lâm Đồng - VN - VIETNAM</td>
    </tr>
    <tr>
      <td>Mã vận đơn/Số hiệu: CA245887277VN [COD] thuộc đơn hàng số: CA245887277VN</td>
      <td>CA245887277VN</td>
    </tr>
    <tr>
      <td>Số hiệu: CA245887277VN (CTN009)</td>
      <td>Mã đơn hàng/Số hiệu gốc: /CA245887277VN</td>
    </tr>
  </table>
  <table>
    <tr><th>STT</th><th>Tên dịch vụ</th><th>Thông tin dịch vụ</th></tr>
    <tr><td>1</td><td>COD</td><td>Số tiền: 500000<br>Ghi chú: Giao giờ hành chính</td></tr>
  </table>
  <table>
    <tr><th>STT</th><th>Ngày giờ</th><th>Trạng thái</th><th>Vị trí</th></tr>
    <tr><td>1</td><td>01/12/2026 08:00</td><td>Chấp nhận</td><td>223428</td></tr>
    <tr><td>2</td><td>01/12/2026 10:00</td><td>Đang phát</td><td>670000</td></tr>
  </table>
</body></html>
`;

test('parseTraceDetailHtml filters radio table, keeps origin/dest row first, and preserves GTGT line breaks', () => {
  const result = parseTraceDetailHtml(SAMPLE_HTML, 'CA245887277VN');
  assert.equal(result.itemCode, 'CA245887277VN');
  assert.ok(result.summaryTopRows.length >= 2, 'should parse BCCP top summary rows');
  assert.deepEqual(result.summaryTopRows[0], [
    '223428 - KHL Gia Bình (PORTAL) - VN - VIETNAM',
    '67 - Lâm Đồng - VN - VIETNAM'
  ]);

  // Radio search table must be skipped; remaining tables should be mapped
  assert.equal(result.tables.length, 2);
  assert.equal(result.tables[0].title, 'Dịch vụ GTGT');
  assert.ok(result.tables[0].rows[0][2].includes('\n'), 'GTGT info cell should preserve line breaks');
  assert.equal(result.tables[1].title, 'Thông tin trạng thái');
  assert.equal(result.tables[1].rows.length, 2);
});

test('parseTraceDetailHtml returns empty tables on empty page', () => {
  const result = parseTraceDetailHtml('<html><body><p>Không tìm thấy dữ liệu</p></body></html>', 'XX000000000VN');
  assert.equal(result.tables.length, 0);
  assert.equal(result.summaryTopRows.length, 0);
  assert.equal(result.summaryDetailRows.length, 0);
});
