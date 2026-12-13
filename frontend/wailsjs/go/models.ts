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

}

