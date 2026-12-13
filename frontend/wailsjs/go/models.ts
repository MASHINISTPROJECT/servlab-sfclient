export namespace main {
	
	export class Host {
	    id: string;
	    name: string;
	    address: string;
	    port: number;
	    username: string;
	    authType: string;
	    password?: string;
	    privateKey?: string;
	    keyPassphrase?: string;
	    group?: string;
	    color?: string;
	    fingerprint?: string;
	    createdAt: string;
	
	    static createFrom(source: any = {}) {
	        return new Host(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.address = source["address"];
	        this.port = source["port"];
	        this.username = source["username"];
	        this.authType = source["authType"];
	        this.password = source["password"];
	        this.privateKey = source["privateKey"];
	        this.keyPassphrase = source["keyPassphrase"];
	        this.group = source["group"];
	        this.color = source["color"];
	        this.fingerprint = source["fingerprint"];
	        this.createdAt = source["createdAt"];
	    }
	}
	export class SSHKeyPair {
	    id: string;
	    name: string;
	    algorithm: string;
	    comment?: string;
	    privateKey: string;
	    publicKey: string;
	    passphrase?: string;
	    createdAt: string;
	
	    static createFrom(source: any = {}) {
	        return new SSHKeyPair(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.algorithm = source["algorithm"];
	        this.comment = source["comment"];
	        this.privateKey = source["privateKey"];
	        this.publicKey = source["publicKey"];
	        this.passphrase = source["passphrase"];
	        this.createdAt = source["createdAt"];
	    }
	}
	export class SSHKeyPairInfo {
	    id: string;
	    name: string;
	    algorithm: string;
	    comment?: string;
	    fingerprint: string;
	    createdAt: string;
	
	    static createFrom(source: any = {}) {
	        return new SSHKeyPairInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.algorithm = source["algorithm"];
	        this.comment = source["comment"];
	        this.fingerprint = source["fingerprint"];
	        this.createdAt = source["createdAt"];
	    }
	}

}

