# 單字卡 word-cards

給小孩在 iPad 上複習英文單字的網頁 App。

**網址：** https://laiyimin.github.io/word-cards/

## 功能

- **一個框輸入**：英文和中文打在一起（`apple 蘋果 banana 香蕉`），自動拆成單字卡；支援編號、詞性、KK 音標、例句，也可以把課本照片裡的文字複製過來貼上。
- **兩種複習模式**（在紙上寫，不用在 App 裡打字）
  - 聽英文 → 寫英文拼字＋中文意思（拼字、意思分開判對錯）
  - 聽中文 → 寫英文
- **一輪一輪練**：答錯的字進下一輪，直到全部答對；每輪結束先複習錯的字。
- **錯題本**：第一輪答錯的字自動收進來，之後連續答對 2 次才畢業。
- 慢速發音、逐字母拼讀、例句朗讀、上一張改判、中途暫停可繼續、學習紀錄與連續天數。

## 資料存放

單字和成績存在這個 repo 的 [`data` 分支](https://github.com/laiyimin/word-cards/blob/data/words.json) 裡的 `words.json`。
每台裝置要在 App 的「設定」貼上一組只有這個 repo 寫入權限的 fine-grained token 才能寫入；token 只存在該裝置的瀏覽器中。

程式是純 HTML/CSS/JavaScript，沒有建置步驟，直接由 GitHub Pages 提供。
