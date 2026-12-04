# Deploy SmartWallet lên Azure for Students (1 VM, Docker Compose)

Quy mô: vài người dùng, chạy liên tục. Toàn bộ stack nằm trên **một VM**:

```
Internet ──443──> Caddy (web tĩnh + HTTPS tự động)
                    ├─ /api/*, /socket.io/*, /health ──> api (NestJS, cổng 3000, không mở ra ngoài)
                    └─ còn lại ──> SPA (apps/web/dist)
                  api ──> postgres (volume pgdata) + redis (volume redisdata, AOF)
```

File liên quan: `deploy/docker-compose.prod.yml`, `deploy/Caddyfile`, `deploy/production.env.example`,
`deploy/setup-vm.sh`, `apps/api/Dockerfile.prod`, `apps/web/Dockerfile.prod`.
(`docker-compose.yml` ở thư mục gốc vẫn là bản dev, không dùng trên server.)

## Chi phí ước tính (trừ vào $100 credit, không mất tiền thật)

| Tài nguyên | Ước tính / tháng |
|---|---|
| VM `Standard_B1ms` (1 vCPU, 2 GB RAM), Southeast Asia | ~$15 |
| Public IP Standard (tĩnh) | ~$4 |
| Ổ đĩa StandardSSD 32 GB | ~$2–3 |
| **Tổng** | **~$20–22** |

Muốn tiết kiệm credit hơn có thể dùng `Standard_B1s` (1 GB RAM, nằm trong gói free 750 giờ/tháng của tài khoản sinh viên).
Script đã tạo 2 GB swap nên vẫn chạy được, nhưng build image sẽ chậm và lúc build dễ bị nghẽn.

## 0. Chuẩn bị trên máy bạn

1. Kích hoạt **Azure for Students** bằng email trường (https://azure.microsoft.com/free/students), không cần thẻ.
2. Code phải nằm trên GitHub: commit và push các thay đổi hiện tại, kể cả thư mục `deploy/`.
3. Tạo **Gmail App Password**: tài khoản Google → Bảo mật → Xác minh 2 bước (bật) → Mật khẩu ứng dụng.
   Người dùng phải xác minh email mới đăng nhập được, nên bước này **bắt buộc**.
4. Cài Azure CLI (`winget install Microsoft.AzureCLI`) hoặc làm các bước tương ứng trên portal.azure.com.

## 1. Tạo VM

```bash
az login
az group create -n smartwallet-rg -l southeastasia

# đổi "smartwallet-ten-ban" thành nhãn riêng (chữ thường, duy nhất trong region)
az vm create -g smartwallet-rg -n smartwallet-vm \
  --image Ubuntu2204 --size Standard_B1ms \
  --admin-username azureuser --generate-ssh-keys \
  --public-ip-sku Standard --public-ip-address-dns-name smartwallet-ten-ban \
  --os-disk-size-gb 32 --storage-sku StandardSSD_LRS

az vm open-port -g smartwallet-rg -n smartwallet-vm --port 80,443 --priority 900
```

Tên miền miễn phí sẽ có dạng: **`smartwallet-ten-ban.southeastasia.cloudapp.azure.com`**.

> Nếu báo `RequestDisallowedByAzure` hoặc hết size: tài khoản sinh viên chỉ được dùng một số region.
> Thử `eastasia`, `japaneast` hoặc `koreacentral` (đổi cả `-l` lẫn phần region trong tên miền).

Làm trên Portal thay vì CLI: Create VM → Ubuntu 22.04, size B1ms, xác thực bằng SSH key → Networking: mở inbound 22, 80, 443 →
sau khi tạo, vào Public IP → Configuration → đặt **DNS name label**.

## 2. Cài đặt trên VM

```bash
ssh azureuser@smartwallet-ten-ban.southeastasia.cloudapp.azure.com

# repo private: dùng Personal Access Token (quyền Contents: Read-only) khi git hỏi mật khẩu
git clone https://github.com/<owner>/smartWallet.git
cd smartWallet
bash deploy/setup-vm.sh      # Docker, swap 2 GB, timezone VN, backup Postgres lúc 03:00 hằng ngày
exit                         # đăng nhập lại để nhận quyền nhóm docker
```

## 3. Cấu hình

```bash
ssh azureuser@smartwallet-ten-ban.southeastasia.cloudapp.azure.com
cd smartWallet
cp deploy/production.env.example .env.production
openssl rand -hex 32         # chạy 3 lần: POSTGRES_PASSWORD, JWT_ACCESS_SECRET, JWT_ACTION_SECRET
nano .env.production
```

Cần sửa: `DOMAIN`, `APP_URL` (= `https://` + DOMAIN), 3 secret ở trên, `SMTP_USER`/`SMTP_PASS`/`MAIL_FROM`
(Gmail + App Password), `SEED_ADMIN_EMAIL`/`SEED_ADMIN_PASSWORD`.
Đăng nhập Google và upload hóa đơn (S3) có thể để trống.

## 4. Chạy

```bash
docker compose -f deploy/docker-compose.prod.yml --env-file .env.production up -d --build
# lần đầu mất khoảng 5–10 phút (npm ci + build 2 image)

docker compose -f deploy/docker-compose.prod.yml --env-file .env.production logs -f api   # Ctrl+C để thoát
curl https://smartwallet-ten-ban.southeastasia.cloudapp.azure.com/health
```

Khi khởi động, API tự chạy `prisma migrate deploy` rồi seed (gói Free/Premium, danh mục mặc định, từ khóa, tài khoản admin).
Ở production **không** tạo tài khoản demo. Mở trang web, đăng ký, bấm link xác minh trong email, rồi đăng nhập.

Đặt alias cho gọn:

```bash
echo "alias swc='docker compose -f ~/smartWallet/deploy/docker-compose.prod.yml --env-file ~/smartWallet/.env.production'" >> ~/.bashrc && source ~/.bashrc
swc ps
```

## Vận hành

| Việc | Lệnh |
|---|---|
| Cập nhật code mới | `cd ~/smartWallet && git pull && swc up -d --build` |
| Xem log | `swc logs -f api` / `swc logs -f web` |
| Khởi động lại API | `swc restart api` |
| Backup thủ công | `~/backup-smartwallet.sh` (file nằm ở `~/backups/`) |
| Tải backup về máy | `scp azureuser@<host>:~/backups/*.sql.gz .` |
| Khôi phục | `gunzip -c ~/backups/smartwallet-YYYY-MM-DD.sql.gz \| swc exec -T postgres sh -c 'psql -U "$POSTGRES_USER" "$POSTGRES_DB"'` (dùng trên DB trống) |
| Nâng 1 user lên Premium | Đăng nhập admin → Admin console → Users → Plan |

## Sau tháng 12

- Tạm dừng, giữ dữ liệu: `az vm deallocate -g smartwallet-rg -n smartwallet-vm`. Không còn tính tiền VM, chỉ còn đĩa và IP (~$6/tháng).
- Xóa hẳn: tải backup về trước, rồi `az group delete -n smartwallet-rg`.
- Theo dõi credit còn lại tại https://www.microsoftazuresponsorships.com/Balance.

## Sự cố thường gặp

- **Caddy không lấy được chứng chỉ:** kiểm tra cổng 80/443 đã mở (NSG) và `DOMAIN` khớp đúng DNS label. Xem `swc logs web`.
- **Không nhận được email:** sai App Password hoặc `MAIL_FROM` khác địa chỉ Gmail. Xem `swc logs api | grep -i mail`. Job email tự retry.
- **Build bị kill (exit 137):** thiếu RAM. Kiểm tra swap bằng `free -h`, hoặc tạm nâng VM lên B2s rồi hạ lại.
- **Đăng nhập xong bị văng ra:** `APP_URL` phải là `https://` đúng domain, và `COOKIE_SECURE=true`.
