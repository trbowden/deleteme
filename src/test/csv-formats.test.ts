import { describe, expect, it } from "vitest";
import { parsePasswordExport } from "@shared/csv.ts";

// Header rows as each password manager writes them (values made up).
const FILES: Record<string, string> = {
  google: "name,url,username,password,note\nShop,https://shop.example,me@x.com,pw1,\n",
  apple: "Title,URL,Username,Password,Notes,OTPAuth\nShop,https://shop.example/login,me@x.com,pw1,,\n",
  onepassword: '"Title","Url","Username","Password","OTPAuth","Favorite","Archived","Tags","Notes"\n"Shop","https://shop.example","me@x.com","pw1","","false","false","",""\n',
  bitwarden: "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,,login,Shop,,,0,https://shop.example,me@x.com,pw1,\n,,note,My note,secret text,,0,,,,\n",
  lastpass: "url,username,password,totp,extra,name,grouping,fav\nhttps://shop.example,me@x.com,pw1,,,Shop,,0\nhttp://sn,,,,secret note,Note,,0\n",
  firefox: '"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"\n"https://shop.example","me@x.com","pw1",,"https://shop.example","{x}","1","1","1"\n',
  dashlane: "username,username2,username3,title,password,note,url,category,otpSecret\nme@x.com,,,Shop,pw1,,https://shop.example,,\n",
  proton: "type,name,url,email,username,password,note,totp,createTime,modifyTime,vault\nlogin,Shop,https://shop.example,me@x.com,,pw1,,,1,1,Personal\n",
};

describe("password exports from other managers", () => {
  for (const [name, text] of Object.entries(FILES)) {
    it(`reads ${name}`, () => {
      const r = parsePasswordExport(text);
      expect(r.error).toBeUndefined();
      expect(r.logins).toHaveLength(1);
      expect(r.logins[0]).toMatchObject({ url: expect.stringContaining("shop.example"), username: "me@x.com", password: "pw1" });
    });
  }
  it("names the site from the title column", () => {
    expect(parsePasswordExport(FILES.dashlane).logins[0].name).toBe("Shop");
  });
});
