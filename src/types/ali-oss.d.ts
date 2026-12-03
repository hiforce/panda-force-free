declare module "ali-oss" {
  export default class OSS {
    constructor(options: {
      bucket: string;
      region: string;
      endpoint: string;
      accessKeyId: string;
      accessKeySecret: string;
      stsToken?: string;
      authorizationV4: boolean;
      secure: boolean;
      timeout: number;
    });
    put: import("../server/workspace/attachment-types.js").OssObjectClient["put"];
    signatureUrlV4: import("../server/workspace/attachment-types.js").OssObjectClient["signatureUrlV4"];
    getStream: import("../server/workspace/attachment-types.js").OssObjectClient["getStream"];
  }
}
